/** Who can still be restricted at a client: every clinician who is not on its list yet, with or without a login. */
export interface ClinicianOption { id: string; name: string; type: string }

/** An entry of the "Restricted" tab as the API returns it. */
export interface RestrictedEntry {
  _id: string;
  name: string;
  email: string;
  role: string;
  reason: string;
  restrictedOn: string | null;
}

export const restrictableClinicians = (clinicians: any[] = [], restricted: RestrictedEntry[] = []): ClinicianOption[] => {
  const listed = new Set(restricted.map((entry) => entry._id));
  return clinicians
    .filter((c) => !listed.has(String(c._id)))
    .map((c) => ({ id: String(c._id), name: c.fullName || "Unnamed clinician", type: c.clinicianType || "" }));
};
