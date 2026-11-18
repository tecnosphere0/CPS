> [!IMPORTANT]
> **DRAFT FOR CPS REVIEW - NOT FORMALLY ADOPTED**
> This document is a draft prepared for CPS organizational review and legal confirmation. It does not constitute formal compliance sign-off or legal certification.

# Article 30 Record of Processing Activities (ROPA): Data Inventory

This register catalogues all personal data processed within the CPS CRM & Intranet platform in compliance with Article 30 of the UK GDPR.

---

## Data Inventory Matrix

| Entity / Model | Fields Containing PII | Purpose of Processing | Lawful Basis (UK GDPR) | Retention Period | At-Rest Encryption | Blind Indexed / Hashed |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`users`** | `fullName` | User identification, platform greeting, audit logs. | Art. 6(1)(b) Contract | 7 years post-deactivation | No | No |
| **`users`** | `email` | Primary authentication identifier, notification delivery. | Art. 6(1)(b) Contract | 7 years post-deactivation | No (legacy column maintained during backfill) | No |
| **`users`** | `emailEncrypted` | Encrypted primary authentication identifier. | Art. 6(1)(b) Contract | 7 years post-deactivation | **YES (AES-256-GCM)** | No |
| **`users`** | `emailHash` | Blind index lookup for authentication queries. | Art. 6(1)(b) Contract | 7 years post-deactivation | N/A (Cryptographic Hash) | **YES (HMAC-SHA256)** |
| **`users`** | `passwordHash` | Authentication credential verification. | Art. 6(1)(b) Contract | Active duration; wiped on anonymisation | N/A (One-way Hash) | **YES (bcrypt cost 12)** |
| **`users`** | `lastLoginAt` | Security telemetry, dormant account audits. | Art. 6(1)(f) Legitimate Interest | Indefinite / Life of account | No | No |
| **`clinicians`** | `full_name` | Shift allocation, rota display, clinical profiles. | Art. 6(1)(b) Contract | 7 years post-deactivation | No | No |
| **`clinicians`** | `email`, `phone`, `mobile` | Shift emergency contacts, rota dispatch, sms notices. | Art. 6(1)(b) Contract | 7 years post-deactivation (cleared on anonymisation) | No | No |
| **`clinicians`** | `address`, `postcode` | Travel distance calculation, shift proximity matching. | Art. 6(1)(b) Contract | 7 years post-deactivation (cleared on anonymisation) | No | No |
| **`clinicians`** | `gphc_number`, `gmc_number` | Statutory clinical validation and credential verification. | Art. 6(1)(c) Legal Obligation | 7 years post-deactivation | No | No |
| **`clinician_compliance_docs`** | `file_url`, `storage_path`, `file_name` | Verification of DBS, indemnity, safeguarding training. | Art. 6(1)(c) Legal Obligation & Art. 9 / DPA 2018 | 7 years post-deactivation | S3 Server-Side Encryption (KMS) | No |
| **`shifts`** | `clinician_id`, `start_time`, `end_time` | Clinical shift scheduling, NHS primary care staffing. | Art. 6(1)(b) Contract & Art. 6(1)(c) Legal Obligation | 7 years (organizational clinical retention) | No | No |
| **`timesheets`** | `clinician_id`, `hours_worked`, `rate` | Payroll calculation, client invoicing, tax reporting. | Art. 6(1)(c) Legal Obligation (Financial & Payroll) | 7 years (statutory financial retention) | No | No |
| **`clinician_leave_entries`** | `clinician_id`, `start_date`, `end_date`, `reason` | Workforce planning, statutory leave entitlements. | Art. 6(1)(b) Contract | 7 years (statutory employment record) | No | No |
| **`audit_logs`** | `userId`, `ipAddress`, `userAgent`, `metadata` | Security auditing, access verification, forensic review. | Art. 6(1)(f) Legitimate Interest & Art. 6(1)(c) Legal Obligation | Indefinite / 7 years (provisional default) | No (PII fields masked/redacted before storage) | Masked |

---

## Data Transfers & Third-Party Processors

| Processor | Purpose | Location | Transfer Mechanism | Security Controls |
| :--- | :--- | :--- | :--- | :--- |
| **AWS (EU-West-2 London)** | Cloud infrastructure, PostgreSQL RDS, S3 storage | United Kingdom | UK GDPR Adequacy / Direct UK Establishment | KMS encryption, private VPC, IAM Least Privilege |
| **PostgreSQL RDS** | Primary relational database storage | United Kingdom | Direct UK Establishment | TLS 1.3 in transit, AES-256 storage encryption |
| **NHSmail (Nodemailer SMTP)** | Clinical communications, shift notices | United Kingdom | Direct UK Establishment | TLS 1.3 enforced, email body excluded from audit logs |
