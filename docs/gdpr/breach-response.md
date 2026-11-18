> [!IMPORTANT]
> **DRAFT FOR CPS REVIEW - NOT FORMALLY ADOPTED**
> This document is a draft prepared for CPS organizational review and legal confirmation. It does not constitute formal compliance sign-off or legal certification.

# Core Prescribing Solutions (CPS) - Data Breach Response Procedure

## 1. Purpose & Scope
This procedure establishes the operational protocol for identifying, containing, assessing, and reporting data breaches involving Personal Identifiable Information (PII) or confidential credentials within the CPS CRM & Intranet platform, in strict accordance with Articles 33 and 34 of the UK GDPR.

---

## 2. Definition of a Personal Data Breach
A breach of security leading to the accidental or unlawful destruction, loss, alteration, unauthorised disclosure of, or access to, personal data transmitted, stored, or otherwise processed within the CPS environment.

**Examples:**
- Unauthorised exfiltration or public exposure of database tables or backups.
- Compromise of Super Admin or clinician login credentials.
- Accidental disclosure of clinician compliance/DBS documents to unauthorised parties.
- Exposure of environment variables or cryptographic keys (`JWT_SECRET`, `EMAIL_ENC_KEY`).

---

## 3. Incident Response Timeline & 72-Hour Rule

```mermaid
flowchart LR
    A["T0: Detection"] --> B["T + 2h: Initial Containment"]
    B --> C["T + 12h: Severity Assessment"]
    C --> D{"Risk to Rights & Freedoms?"}
    D -- "Likely (ICO Reportable)" --> E["T + 72h: Statutory ICO Notification"]
    D -- "High Risk to Individuals" --> F["Without Undue Delay: Subject Notification"]
    D -- "Unlikely" --> G["Internal Log Only"]
```

---

## 4. Phase-by-Phase Response Workflow

### Phase 1: Immediate Containment & Isolation (Hours 0 – 2)
1. **Revoke Active Sessions:**
   - Invalidate compromised user session tokens immediately via database deactivation (`PATCH /api/auth/users/:id/deactivate`) or token blacklist cache.
2. **Credential Rotation:**
   - Force immediate password reset flag (`mustChangePassword: true`) for all suspected accounts.
   - If server secrets (`JWT_SECRET`, database credentials, API keys) are compromised, initiate immediate zero-downtime key rotation and redeployment.
3. **Network Isolation:**
   - Block malicious source IPs at firewall / reverse proxy (Nginx / AWS WAF).
   - If active exfiltration is detected, temporarily isolate affected backend containers while preserving volatile system logs for forensic analysis.

### Phase 2: Forensic Investigation & Severity Assessment (Hours 2 – 24)
1. **Determine Affected Datasets:**
   - Query `audit_logs` table using actor IDs, target resources, and timestamps:
     ```sql
     SELECT * FROM audit_logs 
     WHERE created_at BETWEEN $START_TIME AND $END_TIME 
     ORDER BY created_at ASC;
     ```
2. **Assess Risk to Data Subject Rights:**
   - **Low Risk:** Encrypted data exposed where encryption key was NOT compromised (AES-256 encrypted fields remain secure).
   - **High Risk:** Plaintext personal identifiers, financial data, or clinical credentials accessed.

### Phase 3: Regulatory & Subject Notifications (Hours 24 – 72)
1. **ICO Notification (Within 72 Hours):**
   - If the breach is likely to result in a risk to the rights and freedoms of natural persons, the DPO must formally notify the **Information Commissioner's Office (ICO)** via the ICO Breach Reporting Portal.
   - Mandatory notification content:
     - Nature of personal data breach, categories, and approximate number of data subjects.
     - Name and contact details of the Data Protection Officer.
     - Likely consequences of the breach.
     - Measures taken or proposed to address and mitigate the breach.
2. **Notification to Data Subjects (Article 34):**
   - If the breach presents a **high risk** to individual rights (e.g., identity theft, fraud, financial damage), affected staff and clinicians must be informed directly in clear and plain language without undue delay.

### Phase 4: Remediation & Post-Incident Review
1. Patch underlying vulnerability (code defect, dependency exploit, IAM over-permission).
2. Record breach incident in the **CPS Internal Breach Register** (mandatory even if non-reportable to ICO).
3. Review and update Data Protection Impact Assessments (DPIAs) and security baselines.
