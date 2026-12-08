# Go High Level — Partner / Lead Pipeline Setup

Paste or hand this to whoever configures Go High Level (GHL). The 100 Collection portal posts a webhook whenever a contact moves through the partner pipeline.

## Pipeline stages (in order)

| Order | Portal stage key | Label | When it fires |
|------:|------------------|-------|---------------|
| 1 | `new_lead` | New lead | New partner application created |
| 2 | `qualified` | Qualified | Admin marks application Qualified |
| 3 | `contacted` | Contacted | Admin marks Contacted, or sends Interview invite |
| 4 | `in_review` | In Review | Admin marks In Review |
| 5 | `approved` | Approved | Application approved / partner created |
| 6 | `license_agreement_signed` | License agreement signed | Funnel: Contract Signed complete |
| 7 | `paid` | Paid | Funnel: Onboarding fee Paid |
| 8 | `onboarding` | Onboarding | Funnel enters content/build work |
| 9 | `active_member` | Active member | Funnel listed / Fully Live |

Rejects also post with `stage: "disqualified"` / `decision: "disqualified"` (optional separate webhook).

## What to create in GHL

### Option A — One inbound webhook + one workflow (simplest)

1. In GHL: **Automation → Workflows → Create Workflow**.
2. Trigger: **Inbound Webhook** (Lead Connector / webhook trigger).
3. Copy the webhook URL.
4. In the portal: **Settings → GHL Integration**
   - Turn **Enable GHL sync** on
   - Paste that URL into **Fallback webhook URL**
   - Leave per-stage URLs blank (they fall back to this one)
5. In the workflow, add a **If / Else** (or Switch) on custom value / webhook payload field:
   - `stage` equals `new_lead` → …
   - `stage` equals `qualified` → …
   - …repeat for each stage key above
6. In each branch:
   - **Find Contact** by `contact.email` (create if missing)
   - Update contact first/last name, phone from `contact.*`
   - Move opportunity / apply pipeline stage / add tag matching the stage
   - Recommended tag format: the payload’s `tag` field (`new-lead`, `qualified`, `in-review`, …)

### Option B — One webhook URL per stage (clearest for ops)

1. Create **9 inbound webhook triggers** (or 9 workflows), one per stage label above.
2. Paste each URL into the matching per-stage field in portal **Settings → GHL Integration**.
3. Each workflow only needs: Find/Create Contact by email → set pipeline stage / tag for that stage.

Optional 10th URL for **Disqualified**.

## Webhook payload (JSON)

Every fire POSTs JSON like:

```json
{
  "event": "portal_pipeline_stage",
  "timestamp": "2026-05-01T15:04:05.000Z",
  "stage": "contacted",
  "stage_label": "Contacted",
  "pipeline_stage": "Contacted",
  "tag": "contacted",
  "decision": "contacted",
  "contact": {
    "first_name": "Jane",
    "last_name": "Doe",
    "email": "jane@example.com",
    "phone": "+15551234567"
  },
  "application_id": "…",
  "partner_id": "…",
  "partner_name": "Acme Stays",
  "company_name": "Acme Stays",
  "applicant_type": "property_manager",
  "property_count": 3,
  "property_addresses": [],
  "previous_stage": "qualified",
  "source": "partner_application_create",
  "is_test": false,
  "stage_order": 3,
  "stage_total": 9
}
```

### Fields GHL should use

| Field | Use |
|-------|-----|
| `contact.email` | Match / create contact (required) |
| `contact.first_name`, `contact.last_name`, `contact.phone` | Contact fields |
| `stage` | Branching / pipeline stage key |
| `stage_label` / `pipeline_stage` | Human-readable stage name |
| `tag` | Tag to apply (`new-lead`, `in-review`, …) |
| `partner_name` / `company_name` | Company name on contact |
| `application_id` / `partner_id` | Optional custom fields for support |

**Approved** also sets `decision: "qualified"` for older workflows that listened for that value.

## Suggested GHL pipeline / opportunity stages

Mirror these names exactly so reporting matches the portal:

1. New lead  
2. Qualified  
3. Contacted  
4. In Review  
5. Approved  
6. License agreement signed  
7. Paid  
8. Onboarding  
9. Active member  

(Plus a lost/disqualified outcome if you use opportunities.)

## Testing

1. Portal **Settings → GHL Integration** → pick a stage → **Send test**.
2. Confirm the workflow ran and a test contact `test@example.com` was updated (safe to delete).
3. Submit a real test application and watch **New lead** fire.
4. Advance the application in Admin → Applications and confirm each stage webhook.

## Notes for GHL admins

- Idempotent on the portal side for post-approve milestones (partner stores synced stages). Early application stages fire when admins change status — avoid double-clicking advance.
- If sync is off or a URL is missing, the portal skips or returns an error; application/partner flows are not blocked.
- Contact email is required; rows without email will not sync.
