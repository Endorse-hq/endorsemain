import { useEffect, useState } from "react";
import { collection, deleteDoc, doc, onSnapshot, orderBy, query, setDoc, Timestamp, updateDoc, writeBatch } from "firebase/firestore";
import { db } from "@/components/client";
import { compressImage } from "@/lib/blogImage";
import type { Invoice } from "@/pages/Invoices";

/** Invoices live in Firestore at users/{uid}/invoices, so they follow the user to any device. */
const invoicesOf = (uid: string) => collection(db, "users", uid, "invoices");
const invoiceRef = (uid: string, id: string) => doc(db, "users", uid, "invoices", id);

/** Before December 2026 invoices were kept only in the browser, under this key. */
const BROWSER_KEY = "endorse_user_invoices";
const LOGO = { maxWidth: 600, maxBytes: 80 * 1024 };
const SAVE_TIMEOUT_MS = 20_000;

/** Firestore writes wait forever when the connection drops, so give up after a while. */
const withTimeout = <T,>(promise: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Check your internet connection and try again.")), SAVE_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

/** The user's invoices, newest first, kept up to date across devices. */
export function useInvoices(uid: string | undefined) {
  const [state, setState] = useState<{ invoices: Invoice[]; loading: boolean; failed: boolean }>({ invoices: [], loading: true, failed: false });
  useEffect(() => {
    setState({ invoices: [], loading: true, failed: false });
    if (!uid) return;
    return onSnapshot(
      query(invoicesOf(uid), orderBy("createdAt", "desc")),
      (snap) => setState({ invoices: snap.docs.map((d) => ({ ...d.data(), id: d.id }) as Invoice), loading: false, failed: false }),
      (err) => {
        console.error("Could not load invoices:", err);
        setState({ invoices: [], loading: false, failed: true });
      }
    );
  }, [uid]);
  return state;
}

/** Saving the same ID again replaces that invoice, so a retry never makes a duplicate. */
export const saveInvoice = (uid: string, invoice: Invoice, createdAt = Date.now()) => {
  const { id, ...rest } = invoice;
  // Firestore refuses undefined values; going through JSON drops them.
  const fields = JSON.parse(JSON.stringify(rest));
  return withTimeout(setDoc(invoiceRef(uid, id), { ...fields, createdAt: Timestamp.fromMillis(createdAt) }));
};

export const markInvoicePaid = (uid: string, id: string) => withTimeout(updateDoc(invoiceRef(uid, id), { status: "paid" }));

export const deleteInvoice = (uid: string, id: string) => withTimeout(deleteDoc(invoiceRef(uid, id)));

export const deleteInvoices = async (uid: string, ids: string[]) => {
  for (let i = 0; i < ids.length; i += 400) {
    const batch = writeBatch(db);
    ids.slice(i, i + 400).forEach((id) => batch.delete(invoiceRef(uid, id)));
    await withTimeout(batch.commit());
  }
};

/** The next number for this year. Counts up from the highest used, so deleting one never repeats a number. */
export const nextInvoiceNumber = (invoices: Pick<Invoice, "number">[], year = new Date().getFullYear()) => {
  const prefix = `INV-${year}-`;
  const highest = invoices.reduce((max, { number }) => {
    const n = number?.startsWith(prefix) ? Number(number.slice(prefix.length)) : 0;
    return Number.isInteger(n) && n > max ? n : max;
  }, 0);
  return `${prefix}${String(highest + 1).padStart(3, "0")}`;
};

export const compressLogo = (file: File) => compressImage(file, LOGO);

export const browserInvoices = (): Invoice[] => {
  try {
    const saved = JSON.parse(localStorage.getItem(BROWSER_KEY) || "[]");
    return Array.isArray(saved) ? saved.filter((inv) => inv && typeof inv.id === "string" && inv.id && !inv.id.includes("/")) : [];
  } catch {
    return [];
  }
};

/** Moves this browser's invoices into the account. Each one leaves the browser only once it is saved. */
export const importBrowserInvoices = async (uid: string) => {
  const list = browserInvoices();
  const remaining = new Map(list.map((inv) => [inv.id, inv]));
  try {
    for (const inv of [...list].reverse()) {
      let companyLogo = inv.companyLogo;
      // Old logos were kept at full size, which can be too big for the database.
      if (companyLogo && companyLogo.length > LOGO.maxBytes * 1.4) {
        const blob = await (await fetch(companyLogo)).blob();
        companyLogo = await compressLogo(new File([blob], "logo", { type: blob.type }));
      }
      const madeAt = Number(inv.id.replace("inv-", ""));
      await saveInvoice(uid, { ...inv, companyLogo }, madeAt > 0 ? madeAt : Date.parse(inv.issueDate) || Date.now());
      remaining.delete(inv.id);
      if (remaining.size) localStorage.setItem(BROWSER_KEY, JSON.stringify([...remaining.values()]));
      else localStorage.removeItem(BROWSER_KEY);
    }
  } catch (err) {
    console.error("Could not move every invoice:", err);
  }
  return { moved: list.length - remaining.size, left: remaining.size };
};
