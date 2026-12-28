/**
 * Who has paid access. A plan is either the user's own (Polar, an older payment or a gift) or
 * comes from their team. Team access is never trusted from the member's profile: it is checked
 * against the team owner's plan each time, so it ends when the owner's plan or the membership does.
 */
import * as admin from "firebase-admin";
import { isVerifiedAdmin } from "./admins";

type Data = admin.firestore.DocumentData | undefined;
/** Reads one document; pass `(ref) => tx.get(ref)` inside a transaction. */
type Read = (ref: admin.firestore.DocumentReference) => Promise<admin.firestore.DocumentSnapshot>;

/** paymentProvider on members whose Business plan is only a copy, for display, of their team's. */
export const TEAM_PROVIDER = "team";

// A plan with no end date (payments made before plans expired) stays active.
export const hasActivePaidPlan = (data: Data): boolean => {
  if (!data || (data.plan !== "pro" && data.plan !== "business")) return false;
  const endsAt = data.planExpiresAt?.toMillis?.();
  return endsAt === undefined || endsAt > Date.now();
};

/**
 * True if the plan on this profile was given by a team. Members who joined before TEAM_PROVIDER
 * existed have a Business plan with neither an end date nor a provider.
 */
export const isTeamPlan = (data: Data, ownsTeam: boolean): boolean =>
  data?.paymentProvider === TEAM_PROVIDER ||
  (!ownsTeam && !!data?.teamId && data.plan === "business" && !data.planExpiresAt && !data.paymentProvider);

/** Whether the team's owner has their own active Business plan (or is an Endorse admin). */
export const teamHasBusiness = async (team: Data, read: Read = (ref) => ref.get()): Promise<boolean> => {
  if (!team?.ownerId) return false;
  const owner = (await read(admin.firestore().collection("users").doc(team.ownerId))).data();
  if (owner?.plan === "business" && hasActivePaidPlan(owner) && !isTeamPlan(owner, true)) return true;
  const account = await admin.auth().getUser(team.ownerId).catch((err) => {
    if (err?.code === "auth/user-not-found") return null;
    throw err;
  });
  return isVerifiedAdmin(account ? { token: { email: account.email, email_verified: account.emailVerified } } : undefined);
};

/** Whether the user can use paid features: through their own plan, or as a member of a paying team. */
export const hasPaidAccess = async (uid: string, user: Data, read: Read = (ref) => ref.get()): Promise<boolean> => {
  if (!user?.teamId) return hasActivePaidPlan(user) && !isTeamPlan(user, false);
  const teamRef = admin.firestore().collection("teams").doc(user.teamId);
  const team = (await read(teamRef)).data();
  const ownsTeam = team?.ownerId === uid;
  if (hasActivePaidPlan(user) && !isTeamPlan(user, ownsTeam)) return true;
  if (!team || ownsTeam) return false;
  const member = await read(teamRef.collection("members").doc(uid));
  return member.exists && teamHasBusiness(team, read);
};
