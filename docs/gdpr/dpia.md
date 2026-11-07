> [!IMPORTANT]
> **DRAFT FOR CPS REVIEW - NOT FORMALLY ADOPTED**
> This document is a draft prepared for CPS organizational review and legal confirmation. It does not constitute formal compliance sign-off or legal certification.

# Data Protection Impact Assessment (DPIA): CPS CRM & Intranet Platform

## 1. Context & Purpose
Core Prescribing Solutions (CPS) operates a workforce management and healthcare intranet system facilitating clinical recruitment, rota scheduling, shift allocation, compliance monitoring, leave tracking, and invoicing across primary care networks (PCNs), GP federations, and Integrated Care Boards (ICBs).

This DPIA evaluates personal data processing within the platform pursuant to UK GDPR Article 35, identifying risks to data subjects and the architectural controls implemented in **Module 01: Authentication & Security**.

---

## 2. Description of Processing

### 2.1 Data Subjects
1. **Clinical Staff & Contractors:** Clinical pharmacists, pharmacy technicians, GPs, nurses.
2. **CPS Internal Operations & Management:** Directors, Operations Managers, Finance Officers, Compliance Officers, Workforce Planners.
3. **Practice & PCN Primary Contacts:** Practice managers, federation leads.

### 2.2 Categories of Personal Data
- **Identity & Contact Data:** Full names, personal email addresses, phone numbers, postal addresses.
- **Professional & Registration Data:** GPhC / GMC registration numbers, clinical qualifications, professional indemnity records.
- **Compliance & Vetting Data:** Disclosure and Barring Service (DBS) certificates, mandatory training certificates, right-to-work documentation.
- **Operational & Financial Data:** Shift attendance records, time logs, hourly pay rates, bank invoice references.
- **System Telemetry & Security Data:** IP addresses, login timestamps, user agent strings, cryptographic email hashes.

---

## 3. Necessity & Proportionality Assessment
- **Lawful Bases (UK GDPR Article 6):**
  - **Article 6(1)(b) Contract:** Necessary for employment contracts, shift scheduling, and contractor remuneration.
  - **Article 6(1)(c) Legal Obligation:** Compliance reporting and statutory records.
  - **Article 6(1)(f) Legitimate Interests:** Platform security, fraud prevention, access auditing, and system stability.
- **Special Category Data (UK GDPR Article 9):**
  - Criminal background check metadata (DBS status) processed under Article 10 / Data Protection Act 2018 Schedule 1 (safeguarding vulnerable patients in NHS primary care settings).

---

## 4. Privacy Risk Analysis & Implemented Safeguards

| Threat / Risk | Likelihood | Impact | Architectural Mitigation in Module 01 | Residual Risk |
| :--- | :--- | :--- | :--- | :--- |
| **1. Database Compromise / Exfiltration** <br> Direct breach of PostgreSQL database leaks all clinician contact information. | Medium | High | **AES-256-GCM Envelope Encryption:** Personal emails encrypted at rest using `EMAIL_ENC_KEY`. Blind indexing via HMAC-SHA256 (`email_hash`) allows lookups without plaintext exposure. | **Low** |
| **2. Credential Stuffing & Brute Force** <br> Automated password attacks on staff login endpoints. | High | High | **Layered Rate Limiting & Lockout (AUTH 05):** IP sliding-window limits, exponential backoff, account lockout after 5 consecutive failures, CAPTCHA threshold validation. | **Low** |
| **3. Privilege Escalation & Unauthorized Access** <br> Clinician or staff accesses restricted financial dashboards or director reports. | Medium | High | **Default Deny & CASL RBAC/PBAC (AUTH 06, AUTH 07, AUTH 08):** All routes closed by default. Granular CASL ability enforcement. Strict permission checks on `/api/finance/*`. | **Low** |
| **4. Orphaned Leaver Access** <br> Terminated contractor continues accessing patient rotas via old valid JWT token. | Medium | High | **Immediate Token Invalidation & In-Memory Status Cache (AUTH 11):** Instant token rejection with `403 AUTH_ACCOUNT_DEACTIVATED` upon administrative deactivation. | **Low** |
| **5. Tampering with Audit Trails** <br> Rogue administrator modifies historical actions or deletes compliance changes. | Low | Critical | **Append-Only Audit Architecture (AUTH 09):** Automatic `AsyncLocalStorage` audit context. Read/Append only. Expired logs purged solely according to statutory retention policy. | **Low** |
| **6. Indefinite Retention of Former Staff PII** <br> Storing former clinicians' personal details indefinitely violates Article 5(1)(e). | Medium | Medium | **Automated Retention Anonymisation CLI (AUTH 12):** Leavers past statutory 7-year retention pseudonymised (`Anonymised User`) while preserving clinical rotas and financial integrity. | **Low** |

---

## 5. Technical Safeguards Summary (Pending CPS Review)
The technical safeguards implemented in Module 01 provide encryption at rest, blind indexing, granular role separation, immediate token revocation, and automated 7-year anonymisation. Formal adoption and compliance sign-off remain subject to review by CPS management and designated governance officers.
