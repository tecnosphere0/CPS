> [!IMPORTANT]
> **DRAFT FOR CPS REVIEW - NOT FORMALLY ADOPTED**
> This document is a draft prepared for CPS organizational review and legal confirmation. It does not constitute formal compliance sign-off or legal certification.

# Core Prescribing Solutions (CPS) - Data Subject Access Request (DSAR) Procedure

## 1. Overview & Regulatory Framework
Under the UK General Data Protection Regulation (UK GDPR, Article 15) and the Data Protection Act 2018, data subjects (employees, contractors, clinical staff, clients) have the statutory right to obtain confirmation as to whether personal data concerning them is being processed, and where that is the case, access to their personal data and supplementary details regarding processing.

This document outlines the standard operational procedure for receiving, validating, fulfilling, and recording DSARs within the CPS CRM & Intranet platform.

---

## 2. Timelines & Responsibilities
- **Statutory Deadline:** Within **one calendar month** of receipt of a verified request (extendable by up to two additional months for exceptionally complex requests, with formal notification provided within the first month).
- **Responsible Officers:**
  - **Data Protection Officer (DPO):** Validates request legality, oversees third-party redactions, and issues final release approval.
  - **Super Administrator:** Executes system export, verifies technical bundle completeness, and applies cryptographic safeguards for data transmission.
- **Cost:** Free of charge. Manifestly unfounded or excessive requests may be refused or subjected to a reasonable administrative fee pursuant to UK GDPR Art. 12(5).

---

## 3. End-to-End DSAR Workflow

```mermaid
flowchart TD
    A["1. Request Received (Email / Portal / In-person)"] --> B["2. Identity Verification (DPO checks photo ID / NHS email)"]
    B --> C{"Identity Verified?"}
    C -- "No" --> D["Request additional verification; pause statutory clock"]
    C -- "Yes" --> E["3. Super Admin Triggers Automated Export Endpoint"]
    E --> F["GET /api/auth/users/:id/export"]
    F --> G["4. Redaction Review (DPO checks for 3rd-party PII)"]
    G --> H["5. Secure Delivery (Password-protected / Encrypted link)"]
    H --> I["6. Audit Logging & Compliance Ledger Close"]
```

### Step 1: Receipt & Logging
1. Requests received via official channels (`dpo@coreprescribing.co.uk` or intranet helpdesk).
2. Request logged in the CPS DSAR Registry: date of receipt, requestor identity, scope, statutory deadline.

### Step 2: Verification of Identity
To prevent unlawful disclosure of personal data:
- Current staff: Request originated from registered `@coreprescribing.co.uk` or verified NHS.net email account.
- Leavers / Former staff: Photo ID verification (passport, driving licence) and confirmation of address.

### Step 3: Technical Extraction via Platform API
The platform provides an authenticated, automated extraction endpoint restricted to `super_admin`:
- **Endpoint:** `GET /api/auth/users/:id/export`
- **Output:** Machine-readable JSON package conforming to UK GDPR Article 15 requirements.
- **Data Extracted:**
  - Core User Profile (name, email, role, activity timestamps).
  - Linked Clinician Profile (GPhC/GMC registration, contact details, mobile).
  - Shift and Rota History (assigned shifts, rota patterns).
  - Timesheet & Financial Submissions (submitted hours, approval notes, rates).
  - Leave Requests and Allowances.
  - Compliance Documents (training certifications, DBS status, document metadata).
  - User Audit History (system actions performed by or targeting the individual).

### Step 4: Redaction Review
Prior to transmission, the DPO reviews the extracted JSON payload to ensure:
- Personal data of third parties (e.g., patient references, other staff personal notes) is redacted or removed.
- Legal privilege or whistleblowing confidentiality is maintained.

### Step 5: Secure Delivery
The exported file is encrypted (AES-256 ZIP) and transmitted via secure one-time link or encrypted email with decryption keys provided via separate out-of-band communication (SMS/phone).

### Step 6: Immutable Audit Record
Execution of the export endpoint automatically logs an immutable audit event:
- Action: `DSAR_EXPORT`
- Actor: Super Admin user ID
- Target: Subject user ID
- Correlation ID & Timestamp recorded in `audit_logs` table.

---

## 4. Interaction with the Right to Erasure
Staff cannot request immediate erasure of records where statutory retention obligations apply (e.g., shift logs and payroll records retained for 7 years under the CPS organizational retention policy). The DSAR process explains these retention justifications in the formal response letter.
