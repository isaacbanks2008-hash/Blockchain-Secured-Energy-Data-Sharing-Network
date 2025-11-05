// DataSubmission.test.ts
import { describe, it, expect, beforeEach } from "vitest";

const ERR_NOT_AUTHORIZED = 200;
const ERR_REGION_NOT_FOUND = 201;
const ERR_INVALID_HASH = 202;
const ERR_SUBMISSION_EXISTS = 204;
const ERR_INVALID_INTERVAL = 206;
const ERR_ORACLE_REQUIRED = 207;

interface Submission {
  dataHash: Buffer;
  submittedBy: string;
  timestamp: number;
  verified: boolean;
  confidenceScore: number;
}

interface LatestSubmission {
  blockHeight: number;
  dataHash: Buffer;
}

class DataSubmissionMock {
  state: {
    submissionNonce: number;
    dataRetentionPeriod: number;
    submissionInterval: number;
    oraclePrincipal: string;
    submissions: Map<string, Submission>;
    latestSubmission: Map<number, LatestSubmission>;
    regions: Map<number, { utility: string }>;
  } = {
    submissionNonce: 0,
    dataRetentionPeriod: 144,
    submissionInterval: 6,
    oraclePrincipal: "SP000000000000000000002Q6VF78",
    submissions: new Map(),
    latestSubmission: new Map(),
    regions: new Map(),
  };

  blockHeight: number = 1000;
  caller: string = "ST1UTILITY";
  optimizationEngine = {
    getRegion: (id: number) => this.state.regions.get(id) || null,
  };

  constructor() {
    this.reset();
  }

  reset() {
    this.state = {
      submissionNonce: 0,
      dataRetentionPeriod: 144,
      submissionInterval: 6,
      oraclePrincipal: "SP000000000000000000002Q6VF78",
      submissions: new Map(),
      latestSubmission: new Map(),
      regions: new Map(),
    };
    this.blockHeight = 1000;
    this.caller = "ST1UTILITY";
  }

  private makeKey(regionId: number, blockHeight: number): string {
    return `${regionId}-${blockHeight}`;
  }

  submitData(
    regionId: number,
    dataHash: Buffer,
    blockHeight: number
  ): { ok: boolean; value: boolean | number } {
    const region = this.optimizationEngine.getRegion(regionId);
    if (!region) return { ok: false, value: ERR_REGION_NOT_FOUND };
    if (region.utility !== this.caller)
      return { ok: false, value: ERR_NOT_AUTHORIZED };
    if (dataHash.length !== 32) return { ok: false, value: ERR_INVALID_HASH };
    if (blockHeight > this.blockHeight + this.state.dataRetentionPeriod)
      return { ok: false, value: 205 };

    const latest = this.state.latestSubmission.get(regionId);
    if (
      latest &&
      blockHeight - latest.blockHeight < this.state.submissionInterval
    ) {
      return { ok: false, value: ERR_INVALID_INTERVAL };
    }

    const key = this.makeKey(regionId, blockHeight);
    if (this.state.submissions.has(key))
      return { ok: false, value: ERR_SUBMISSION_EXISTS };

    this.state.submissions.set(key, {
      dataHash,
      submittedBy: this.caller,
      timestamp: this.blockHeight,
      verified: false,
      confidenceScore: 0,
    });
    this.state.latestSubmission.set(regionId, { blockHeight, dataHash });
    this.state.submissionNonce += 1;
    return { ok: true, value: true };
  }

  verifySubmission(
    regionId: number,
    blockHeight: number,
    confidenceScore: number
  ): { ok: boolean; value: boolean } {
    if (this.caller !== this.state.oraclePrincipal)
      return { ok: false, value: ERR_ORACLE_REQUIRED };
    const key = this.makeKey(regionId, blockHeight);
    const submission = this.state.submissions.get(key);
    if (!submission) return { ok: false, value: false };
    if (submission.verified) return { ok: false, value: false };
    if (confidenceScore > 100) return { ok: false, value: false };

    this.state.submissions.set(key, {
      ...submission,
      verified: true,
      confidenceScore,
    });
    return { ok: true, value: true };
  }

  setOracle(newOracle: string): { ok: boolean; value: boolean } {
    if (this.caller !== this.state.oraclePrincipal)
      return { ok: false, value: false };
    this.state.oraclePrincipal = newOracle;
    return { ok: true, value: true };
  }

  setRetentionPeriod(blocks: number): { ok: boolean; value: boolean } {
    if (this.caller !== this.state.oraclePrincipal)
      return { ok: false, value: false };
    if (blocks === 0) return { ok: false, value: false };
    this.state.dataRetentionPeriod = blocks;
    return { ok: true, value: true };
  }

  setSubmissionInterval(blocks: number): { ok: boolean; value: boolean } {
    if (this.caller !== this.state.oraclePrincipal)
      return { ok: false, value: false };
    if (blocks < 1) return { ok: false, value: false };
    this.state.submissionInterval = blocks;
    return { ok: true, value: true };
  }

  getSubmission(regionId: number, blockHeight: number): Submission | null {
    return (
      this.state.submissions.get(this.makeKey(regionId, blockHeight)) || null
    );
  }

  getLatestSubmission(regionId: number): LatestSubmission | null {
    return this.state.latestSubmission.get(regionId) || null;
  }
}

describe("DataSubmission", () => {
  let contract: DataSubmissionMock;

  beforeEach(() => {
    contract = new DataSubmissionMock();
    contract.reset();
    contract.state.regions.set(1001, { utility: "ST1UTILITY" });
  });

  it("submits data successfully", () => {
    const hash = Buffer.alloc(32, 1);
    const result = contract.submitData(1001, hash, 1000);
    expect(result.ok).toBe(true);
    const submission = contract.getSubmission(1001, 1000);
    expect(submission?.dataHash).toEqual(hash);
    expect(submission?.submittedBy).toBe("ST1UTILITY");
    expect(submission?.verified).toBe(false);
  });

  it("rejects unauthorized submission", () => {
    contract.caller = "ST2HACKER";
    const hash = Buffer.alloc(32, 1);
    const result = contract.submitData(1001, hash, 1000);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_NOT_AUTHORIZED);
  });

  it("enforces submission interval", () => {
    const hash1 = Buffer.alloc(32, 1);
    contract.submitData(1001, hash1, 1000);
    const hash2 = Buffer.alloc(32, 2);
    const result = contract.submitData(1001, hash2, 1004);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_INTERVAL);
  });

  it("allows submission after interval", () => {
    const hash1 = Buffer.alloc(32, 1);
    contract.submitData(1001, hash1, 1000);
    const hash2 = Buffer.alloc(32, 2);
    const result = contract.submitData(1001, hash2, 1006);
    expect(result.ok).toBe(true);
  });

  it("updates latest submission", () => {
    const hash1 = Buffer.alloc(32, 1);
    contract.submitData(1001, hash1, 1000);
    const hash2 = Buffer.alloc(32, 2);
    contract.submitData(1001, hash2, 1006);
    const latest = contract.getLatestSubmission(1001);
    expect(latest?.blockHeight).toBe(1006);
    expect(latest?.dataHash).toEqual(hash2);
  });

  it("rejects verification by non-oracle", () => {
    const hash = Buffer.alloc(32, 1);
    contract.submitData(1001, hash, 1000);
    contract.caller = "ST2HACKER";
    const result = contract.verifySubmission(1001, 1000, 95);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_ORACLE_REQUIRED);
  });

  it("rejects invalid hash length", () => {
    const hash = Buffer.alloc(31, 1);
    const result = contract.submitData(1001, hash, 1000);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INVALID_HASH);
  });

  it("oracle can update retention and interval", () => {
    contract.caller = contract.state.oraclePrincipal;
    expect(contract.setRetentionPeriod(288).ok).toBe(true);
    expect(contract.state.dataRetentionPeriod).toBe(288);
    expect(contract.setSubmissionInterval(12).ok).toBe(true);
    expect(contract.state.submissionInterval).toBe(12);
  });

  it("non-oracle cannot change settings", () => {
    contract.caller = "ST2HACKER";
    expect(contract.setRetentionPeriod(288).ok).toBe(false);
    expect(contract.setSubmissionInterval(12).ok).toBe(false);
  });
});
