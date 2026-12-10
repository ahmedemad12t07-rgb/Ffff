/**
 * EMP-012 – Asynchronous Simulation & Validation Job Runner
 * Supports QUEUED, RUNNING, COMPLETED, FAILED, CANCELLED lifecycle states.
 */
import crypto from 'node:crypto';
import type { SimulationJobRecord } from '../../types/index.ts';

export interface JobStoreCallbacks {
  saveJob: (job: SimulationJobRecord) => void;
  getJob: (jobId: string) => SimulationJobRecord | null;
}

const activeCancellations = new Set<string>();

export function cancelSimulationJob(jobId: string, callbacks: JobStoreCallbacks): SimulationJobRecord | null {
  const job = callbacks.getJob(jobId);
  if (!job) return null;
  if (job.status === 'COMPLETED' || job.status === 'FAILED' || job.status === 'CANCELLED') {
    return job;
  }
  activeCancellations.add(jobId);
  const updated: SimulationJobRecord = {
    ...job,
    status: 'CANCELLED',
    updatedAtIso: new Date().toISOString(),
    completedAtIso: new Date().toISOString(),
  };
  callbacks.saveJob(updated);
  return updated;
}

export function enqueueAsyncJob<TResult>(input: {
  datasetId: string;
  strategyId: string;
  jobType: SimulationJobRecord['jobType'];
  seed: number;
  config: Record<string, unknown>;
  requestedBy: string;
  callbacks: JobStoreCallbacks;
  worker: () => Promise<TResult> | TResult;
}): SimulationJobRecord {
  const jobId = `JOB_${Date.now()}_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  const queued: SimulationJobRecord = {
    jobId,
    datasetId: input.datasetId,
    strategyId: input.strategyId,
    jobType: input.jobType,
    status: 'QUEUED',
    progressPct: 0,
    seed: input.seed,
    configJson: JSON.stringify(input.config),
    resultJson: null,
    errorMessage: null,
    requestedBy: input.requestedBy,
    createdAtIso: now,
    updatedAtIso: now,
    completedAtIso: null,
  };
  input.callbacks.saveJob(queued);

  setImmediate(async () => {
    if (activeCancellations.has(jobId)) {
      activeCancellations.delete(jobId);
      return;
    }
    const running: SimulationJobRecord = {
      ...queued,
      status: 'RUNNING',
      progressPct: 35,
      updatedAtIso: new Date().toISOString(),
    };
    input.callbacks.saveJob(running);

    try {
      const result = await input.worker();
      if (activeCancellations.has(jobId)) {
        activeCancellations.delete(jobId);
        return;
      }
      const completed: SimulationJobRecord = {
        ...running,
        status: 'COMPLETED',
        progressPct: 100,
        resultJson: JSON.stringify(result),
        updatedAtIso: new Date().toISOString(),
        completedAtIso: new Date().toISOString(),
      };
      input.callbacks.saveJob(completed);
    } catch (err) {
      const failed: SimulationJobRecord = {
        ...running,
        status: 'FAILED',
        progressPct: 100,
        errorMessage: err instanceof Error ? err.message : String(err),
        updatedAtIso: new Date().toISOString(),
        completedAtIso: new Date().toISOString(),
      };
      input.callbacks.saveJob(failed);
    }
  });

  return queued;
}
