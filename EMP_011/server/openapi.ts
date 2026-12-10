/**
 * EMP-011 – OpenAPI 3.1 Specification
 */
import { EMP011_IDENTITY } from '../shared/constants/index.ts';

export const EMP011_OPENAPI_SPEC = {
  openapi: '3.1.0',
  info: {
    title: 'SUPREME GOLD AI INSTITUTION – EMP-011 Capital Management API',
    version: EMP011_IDENTITY.softwareVersion,
    description:
      'Deterministic Capital Management, Position Sizing, Margin Intelligence, Exposure, Protection & Pre-Trade Risk Gate API. Read-only regarding broker order execution.',
  },
  servers: [{ url: '/api/v1', description: 'Institutional API v1' }],
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'HMAC-SHA256 Token' },
    },
  },
  security: [{ bearerAuth: [] }],
  paths: {
    '/health': { get: { summary: 'System, SQLite, PostgreSQL, and bridge health', responses: { '200': { description: 'Health payload' } } } },
    '/account': { get: { summary: 'Get validated account & Cent normalization state', responses: { '200': { description: 'Account state' } } } },
    '/account/snapshot': { post: { summary: 'Record versioned account snapshot', responses: { '201': { description: 'Snapshot recorded' } } } },
    '/broker/specifications': { get: { summary: 'List verified broker symbol specifications', responses: { '200': { description: 'Spec list' } } } },
    '/broker/specifications/validate': { post: { summary: 'Validate & persist broker specification', responses: { '201': { description: 'Spec validated' } } } },
    '/risk-policy': {
      get: { summary: 'Get active approved risk policy & history', responses: { '200': { description: 'Policy state' } } },
      post: { summary: 'Create draft risk policy (MGR-003 only)', responses: { '201': { description: 'Draft policy created' }, '403': { description: 'Forbidden' } } },
    },
    '/risk-policy/approve': { post: { summary: 'Approve draft risk policy (MGR-003 / CEO only)', responses: { '200': { description: 'Policy approved' }, '403': { description: 'Forbidden' } } } },
    '/position-sizing/calculate': { post: { summary: 'Deterministic Decimal.js position sizing', responses: { '200': { description: 'Sizing result' } } } },
    '/risk/pre-trade/validate': { post: { summary: '19-step final pre-trade risk gate', responses: { '200': { description: 'Risk decision issued' } } } },
    '/risk/decisions': { get: { summary: 'List immutable risk decisions', responses: { '200': { description: 'Decision records' } } } },
    '/risk/exposure': { get: { summary: 'Get portfolio exposure & correlation snapshot', responses: { '200': { description: 'Exposure metrics' } } } },
    '/margin/status': { get: { summary: 'Get margin utilization & level status', responses: { '200': { description: 'Margin metrics' } } } },
    '/drawdown/status': { get: { summary: 'Get daily & peak drawdown status', responses: { '200': { description: 'Drawdown metrics' } } } },
    '/simulation/stress': { post: { summary: 'Run 9-scenario adversarial stress test', responses: { '200': { description: 'Stress results' } } } },
    '/simulation/monte-carlo': { post: { summary: 'Run seeded Monte Carlo risk simulation', responses: { '200': { description: 'Monte Carlo distribution' } } } },
    '/audit/events': { get: { summary: 'List hash-chained immutable audit events', responses: { '200': { description: 'Audit events + chain status' } } } },
    '/reports': {
      get: { summary: 'List generated institutional reports', responses: { '200': { description: 'Report records' } } },
      post: { summary: 'Generate one of the 25 official reports', responses: { '201': { description: 'Report generated' } } },
    },
    '/integrations/account/import': { post: { summary: 'Read-only account/spec/position import', responses: { '200': { description: 'Imported' }, '403': { description: 'Execution rejected' } } } },
    '/integrations/status': { get: { summary: 'Get integration contracts & bridge status', responses: { '200': { description: 'Integration status' } } } },
  },
} as const;
