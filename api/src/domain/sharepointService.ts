import { AssessmentKey, CaseAssessment } from "./schema.js";
import {
  loadGraphConfig,
  createFolder,
  copyItemToFolder,
  getItemByPath,
  shareItemWithUser,
  uploadFileToFolder,
} from "./graphClient.js";

// Real Microsoft Graph integration. When Graph is not configured yet, the
// service deliberately returns a SharePoint-pending result instead of fake
// URLs. This lets the case and its workflow be tested safely while Entra
// consent/site access is pending.
//
// Expects these to already exist on the real SharePoint site (see README):
//   Risk Assessments/VendorTrace/_Templates/PIA_Template.docx
//   Risk Assessments/VendorTrace/_Templates/Data_AI_Impact_Assessment_Template.docx
//
// UpGuard has NO template file — it's an external tool, not a SharePoint
// document, so there's nothing to copy for it; it just shows up in the
// case's assessment list with a note instead of a fileUrl.

const CASES_FOLDER_PATH = process.env.SHAREPOINT_ROOT_FOLDER ?? "Risk Assessments/VendorTrace";
const TEMPLATES_FOLDER_PATH = `${CASES_FOLDER_PATH}/_Templates`;

/** Business Owner's access to their case folder: "write" (edit, default) or "read". */
export function businessOwnerAccessRole(env = process.env): "read" | "write" {
  return env.SHAREPOINT_BO_ACCESS?.trim().toLowerCase() === "read" ? "read" : "write";
}

const ASSESSMENT_TEMPLATES: Record<AssessmentKey, { label: string; fileName?: string; localTemplate?: string; note?: string }> = {
  PIA: { label: "Privacy Impact Assessment (PIA)", fileName: "PIA_Template.docx", localTemplate: "/templates/PIA_Template.docx" },
  DataAIImpactAssessment: {
    label: "Data & AI Impact Assessment",
    fileName: "Data_AI_Impact_Assessment_Template.docx",
    localTemplate: "/templates/Data_AI_Impact_Assessment_Template.docx",
  },
  UpguardAssessment: {
    label: "UpGuard Security Assessment",
    note: "Sent directly through UpGuard by the Security Governance team — not a SharePoint document.",
  },
};
const ALL_ASSESSMENT_KEYS: AssessmentKey[] = ["PIA", "DataAIImpactAssessment", "UpguardAssessment"];

function slugify(legalName: string): string {
  return legalName.trim();
}

export interface CreatedCaseFolder {
  folderUrl: string | null;
  tprmFileUrl: string | null;
  assessments: CaseAssessment[];
}

export async function createCaseFolder(
  legalName: string,
  requiredAssessmentKeys: AssessmentKey[],
  businessOwnerEmail?: string,
  workbookBuffer?: Buffer
): Promise<CreatedCaseFolder> {
  const config = loadGraphConfig();

  if (!config) {
    return createSharePointPending(requiredAssessmentKeys);
  }

  const folderName = slugify(legalName);
  const folder = await createFolder(CASES_FOLDER_PATH, folderName);

  if (businessOwnerEmail) {
    // The BO gets access to their own case folder only — edit by default so
    // they can fill in their PIA/DIA there (SHAREPOINT_BO_ACCESS=read makes
    // it view-only). Review teams use their existing site permissions. Do not
    // silently create a case the BO cannot access.
    await shareItemWithUser(folder.id, businessOwnerEmail, businessOwnerAccessRole());
  }

  if (!workbookBuffer) {
    throw new Error("The submitted TPRM workbook is required for SharePoint upload");
  }
  const tprmItem = await uploadFileToFolder(
    folder.id,
    `${folderName} - TPRM.xlsx`,
    workbookBuffer,
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );

  const assessments: CaseAssessment[] = [];
  for (const key of requiredAssessmentKeys) {
    const template = ASSESSMENT_TEMPLATES[key];
    if (!template.fileName) {
      assessments.push({ key, label: template.label, status: "pending", applicable: requiredAssessmentKeys.includes(key), note: template.note });
      continue;
    }
    await copyItemToFolder(`${TEMPLATES_FOLDER_PATH}/${template.fileName}`, folder.id, template.fileName);
    const item = await getItemByPath(`${CASES_FOLDER_PATH}/${folderName}/${template.fileName}`);
    assessments.push({
      key,
      label: template.label,
      status: "pending",
      fileUrl: item.webUrl,
      applicable: requiredAssessmentKeys.includes(key),
    });
  }

  return { folderUrl: folder.webUrl, tprmFileUrl: tprmItem.webUrl, assessments };
}

/** Display label for an assessment key — used when an assessment row has to be created after the case already exists. */
export function assessmentLabel(key: AssessmentKey): string {
  return ASSESSMENT_TEMPLATES[key].label;
}

export function assessmentNote(key: AssessmentKey): string | undefined {
  return ASSESSMENT_TEMPLATES[key].note;
}

/**
 * Makes sure the blank template for `key` exists in an already-created case
 * folder — used when an admin adds Privacy / Data / AI to a case after
 * intake, so the PIA or Data & AI Impact Assessment the BO now has to
 * complete is actually there for them to open.
 *
 * Returns the document's SharePoint URL, or null when Graph isn't
 * configured yet (same "SharePoint pending" behaviour as case creation) or
 * the assessment has no document (UpGuard).
 */
export async function ensureAssessmentDocument(legalName: string, key: AssessmentKey): Promise<string | null> {
  const template = ASSESSMENT_TEMPLATES[key];
  if (!template.fileName) return null;
  if (!loadGraphConfig()) return null;

  const folderName = slugify(legalName);
  const targetPath = `${CASES_FOLDER_PATH}/${folderName}/${template.fileName}`;

  // Already there (e.g. the rules engine required it at intake, admin removed the team, then re-added it).
  try {
    const existing = await getItemByPath(targetPath);
    if (existing?.webUrl) return existing.webUrl;
  } catch {
    // not found — fall through and copy it in
  }

  const folder = await getItemByPath(`${CASES_FOLDER_PATH}/${folderName}`);
  await copyItemToFolder(`${TEMPLATES_FOLDER_PATH}/${template.fileName}`, folder.id, template.fileName);
  const item = await getItemByPath(targetPath);
  return item.webUrl;
}

function createSharePointPending(requiredAssessmentKeys: AssessmentKey[]): CreatedCaseFolder {
  const assessments: CaseAssessment[] = ALL_ASSESSMENT_KEYS.map((key) => {
    const template = ASSESSMENT_TEMPLATES[key];
    return {
      key,
      label: template.label,
      status: "pending",
      fileUrl: undefined,
      applicable: requiredAssessmentKeys.includes(key),
      note: template.note,
    };
  });

  return { folderUrl: null, tprmFileUrl: null, assessments };
}
