import { useEffect, useState } from 'react';
import { addDoc, collection, deleteDoc, doc, getDocs, onSnapshot, query, serverTimestamp, where, writeBatch } from 'firebase/firestore';
import { db } from '@/components/client';

/**
 * PDFs people upload, sign themselves and download. The signed file is kept in Firestore
 * `signedCopies`, in base64 chunks like drafts, so it stays in their signed documents.
 */
export interface SignedCopy {
  id: string;
  ownerUid: string;
  name: string;
  size: number;
  chunkCount: number;
  signedAt?: any;
}

export const MAX_SIGNED_BYTES = 15 * 1024 * 1024;
const CHUNK_CHARS = 700_000;
// Firestore writes wait forever when the connection drops, so give up after a while.
const SAVE_TIMEOUT_MS = 60_000;

const toBase64 = (bytes: Uint8Array) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([bytes as BlobPart]));
  });

const writeCopy = async (ownerUid: string, name: string, bytes: Uint8Array) => {
  const base64 = await toBase64(bytes);
  const chunks: string[] = [];
  for (let i = 0; i < base64.length; i += CHUNK_CHARS) chunks.push(base64.slice(i, i + CHUNK_CHARS));

  const ref = await addDoc(collection(db, 'signedCopies'), {
    ownerUid,
    name,
    size: bytes.length,
    chunkCount: chunks.length,
    signedAt: serverTimestamp(),
  });
  try {
    // A batch holds at most 10 MB of writes, so commit the chunks in groups.
    for (let i = 0; i < chunks.length; i += 8) {
      const batch = writeBatch(db);
      chunks.slice(i, i + 8).forEach((data, j) =>
        batch.set(doc(db, 'signedCopies', ref.id, 'chunks', String(i + j)), { index: i + j, data })
      );
      await batch.commit();
    }
  } catch (err) {
    await deleteSignedCopy(ref.id).catch(() => undefined);
    throw err;
  }
};

/** Resolves once the whole file is stored; rejects if it's too large, fails or takes too long. */
export const saveSignedCopy = async (ownerUid: string, name: string, bytes: Uint8Array): Promise<void> => {
  if (bytes.length > MAX_SIGNED_BYTES) throw new Error('too-large');
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), SAVE_TIMEOUT_MS);
  });
  await Promise.race([writeCopy(ownerUid, name, bytes), timeout]).finally(() => clearTimeout(timer));
};

export const loadSignedCopy = async (copy: SignedCopy): Promise<Uint8Array> => {
  const snap = await getDocs(collection(db, 'signedCopies', copy.id, 'chunks'));
  const parts = snap.docs.map((d) => d.data() as { index: number; data: string }).sort((a, b) => a.index - b.index);
  if (parts.length !== copy.chunkCount) throw new Error('incomplete');
  const binary = atob(parts.map((p) => p.data).join(''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

export const deleteSignedCopy = async (id: string) => {
  const chunks = await getDocs(collection(db, 'signedCopies', id, 'chunks'));
  const batch = writeBatch(db);
  chunks.docs.forEach((c) => batch.delete(c.ref));
  await batch.commit();
  await deleteDoc(doc(db, 'signedCopies', id));
};

export const useSignedCopies = (ownerUid?: string | null) => {
  const [copies, setCopies] = useState<SignedCopy[]>([]);
  useEffect(() => {
    setCopies([]);
    if (!ownerUid) return;
    return onSnapshot(
      query(collection(db, 'signedCopies'), where('ownerUid', '==', ownerUid)),
      // 'estimate' dates a copy that is still being saved, so it sorts to the top.
      (snap) => setCopies(snap.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }) as SignedCopy)),
      (err) => console.warn('Could not load signed copies:', err)
    );
  }, [ownerUid]);
  return copies;
};
