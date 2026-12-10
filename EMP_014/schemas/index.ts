/**
 * EMP-014 – Strict Zod Input Validation Schemas
 */
import { z } from 'zod';
import { EVIDENCE_RELIABILITY_CLASSES, FINDING_SEVERITIES, FINDING_STATES, OFFICIAL_9_REPORTS } from '../config/constants.ts';

export const AuditTaskCreateSchema = z.object({
  taskId: z.string().min(3).max(64).regex(/^[a-zA-Z0-9_-]+$/).optional(),
  targetUnit: z.string().min(2).max(64),
  auditScope: z.string().min(3).max(120),
  objective: z.string().min(5).max(500),
});

export const AuditClaimCreateSchema = z.object({
  taskId: z.string().min(3).max(64),
  claimText: z.string().min(5).max(500),
  sourceType: z.string().min(2).max(64),
  assertedBy: z.string().min(2).max(64),
  reliabilityClass: z.enum(EVIDENCE_RELIABILITY_CLASSES),
});

export const EvidenceUploadSchema = z.object({
  taskId: z.string().min(3).max(64),
  claimId: z.string().min(3).max(64).optional(),
  fileName: z.string().min(3).max(120),
  fileSize: z.number().int().positive().max(50 * 1024 * 1024),
  mimeType: z.string().min(3).max(80),
  reliabilityClass: z.enum(EVIDENCE_RELIABILITY_CLASSES),
  fileContentBase64: z.string().min(10),
});

export const FindingCreateSchema = z.object({
  taskId: z.string().min(3).max(64),
  unitId: z.string().min(2).max(64),
  title: z.string().min(3).max(120),
  description: z.string().min(5).max(1000),
  severity: z.enum(FINDING_SEVERITIES),
  correctiveAction: z.string().min(5).max(500),
  deadline: z.string().min(10).max(64),
});

export const FindingStatusUpdateSchema = z.object({
  status: z.enum(FINDING_STATES),
  note: z.string().min(3).max(400),
});

export const ReportGenerateSchema = z.object({
  reportType: z.enum(OFFICIAL_9_REPORTS),
});

export const GeminiExplainSchema = z.object({
  question: z.string().min(3).max(500),
  language: z.enum(['ar', 'en']).default('ar'),
});
