import { describe, it, expect, beforeEach } from "vitest";

const ERR_NOT_AUTHORIZED = 100;
const ERR_INVALID_REGION = 101;
const ERR_ACCESS_DENIED = 103;
const ERR_REQUEST_NOT_FOUND = 104;
const ERR_DUPLICATE_REGION = 111;
const ERR_INSUFFICIENT_DATA = 107;

interface Region {
  utility: string;
  capacityMw: number;
  currentLoadMw: number;
  forecastLoadMw: number;
  timestamp: number;
  active: boolean;
}

interface OptimizationRequest {
  requester: string;
  regionIds: number[];
  timestamp: number;
  status: string;
  totalSurplus: number;
  totalDeficit: number;
  reroutePlan: { from: number; to: number; amount: number }[];
}

interface AccessGrant {
  granter: string;
  grantee: string;
  regions: number[];
}

class OptimizationEngineMock {
  state: {
    nextRequestId: number;
    minRegions: number;
    maxRegions: number;
    optimizationFee: number;
    admin: string;
    regions: Map<number, Region>;
    regionIdsByUtility: Map<string, number>;
    optimizationRequests: Map<number, OptimizationRequest>;
    accessGrants: Map<string, number[]>;
    stxTransfers: Array<{ amount: number; from: string; to: string }>;
  } = {
    nextRequestId: 0,
    minRegions: 2,
    maxRegions: 10,
    optimizationFee: 500,
    admin: "SP000000000000000000002Q6VF78",
    regions: new Map(),
    regionIdsByUtility: new Map(),
    optimizationRequests: new Map(),
    accessGrants: new Map(),
    stxTransfers: [],
  };

  blockHeight: number = 100;
  caller: string = "ST1UTILITY";

  constructor() {
    this.reset();
  }

  reset() {
    this.state = {
      nextRequestId: 0,
      minRegions: 2,
      maxRegions: 10,
      optimizationFee: 500,
      admin: "SP000000000000000000002Q6VF78",
      regions: new Map(),
      regionIdsByUtility: new Map(),
      optimizationRequests: new Map(),
      accessGrants: new Map(),
      stxTransfers: [],
    };
    this.blockHeight = 100;
    this.caller = "ST1UTILITY";
  }

  isAdmin(): boolean {
    return this.caller === this.state.admin;
  }

  registerRegion(
    capacityMw: number,
    currentLoadMw: number,
    forecastLoadMw: number
  ): { ok: boolean; value: number | number } {
    const existingId = this.state.regionIdsByUtility.get(this.caller);
    if (existingId !== undefined)
      return { ok: false, value: ERR_DUPLICATE_REGION };
    if (
      capacityMw > 100000 ||
      currentLoadMw > 100000 ||
      forecastLoadMw > 100000
    )
      return { ok: false, value: 109 };

    const regionId = this.state.nextRequestId + 1000;
    this.state.regions.set(regionId, {
      utility: this.caller,
      capacityMw,
      currentLoadMw,
      forecastLoadMw,
      timestamp: this.blockHeight,
      active: true,
    });
    this.state.regionIdsByUtility.set(this.caller, regionId);
    return { ok: true, value: regionId };
  }

  updateRegionLoad(
    regionId: number,
    currentLoadMw: number,
    forecastLoadMw: number
  ): { ok: boolean; value: boolean } {
    const region = this.state.regions.get(regionId);
    if (!region) return { ok: false, value: false };
    if (region.utility !== this.caller) return { ok: false, value: false };
    if (currentLoadMw > 100000 || forecastLoadMw > 100000)
      return { ok: false, value: false };

    this.state.regions.set(regionId, {
      ...region,
      currentLoadMw,
      forecastLoadMw,
      timestamp: this.blockHeight,
    });
    return { ok: true, value: true };
  }

  grantAccess(
    grantee: string,
    regionIds: number[]
  ): { ok: boolean; value: boolean } {
    const key = `${this.caller}:${grantee}`;
    const current = this.state.accessGrants.get(key) || [];
    const validIds = regionIds.filter((id) => {
      const region = this.state.regions.get(id);
      return region && region.utility === this.caller;
    });
    const newGrants = Array.from(new Set([...current, ...validIds]));
    this.state.accessGrants.set(key, newGrants);
    return { ok: true, value: true };
  }

  requestOptimization(regionIds: number[]): {
    ok: boolean;
    value: number | number;
  } {
    if (
      regionIds.length < this.state.minRegions ||
      regionIds.length > this.state.maxRegions
    )
      return { ok: false, value: ERR_INSUFFICIENT_DATA };

    for (const id of regionIds) {
      const region = this.state.regions.get(id);
      if (!region || !region.active) return { ok: false, value: 101 };
      const hasAccess =
        region.utility === this.caller ||
        (
          this.state.accessGrants.get(`${region.utility}:${this.caller}`) || []
        ).includes(id);
      if (!hasAccess) return { ok: false, value: ERR_ACCESS_DENIED };
    }

    const requestId = this.state.nextRequestId + 1;
    this.state.optimizationRequests.set(requestId, {
      requester: this.caller,
      regionIds,
      timestamp: this.blockHeight,
      status: "pending",
      totalSurplus: 0,
      totalDeficit: 0,
      reroutePlan: [],
    });
    this.state.nextRequestId = requestId;
    this.state.stxTransfers.push({
      amount: this.state.optimizationFee,
      from: this.caller,
      to: this.state.admin,
    });
    return { ok: true, value: requestId };
  }

  executeOptimization(requestId: number): { ok: boolean; value: any } {
    const request = this.state.optimizationRequests.get(requestId);
    if (!request) return { ok: false, value: ERR_REQUEST_NOT_FOUND };
    if (request.status !== "pending") return { ok: false, value: 105 };

    let surplus = 0;
    let deficit = 0;
    const loadData: { id: number; excess: number }[] = [];

    for (const id of request.regionIds) {
      const region = this.state.regions.get(id)!;
      const excess = region.currentLoadMw - region.forecastLoadMw;
      if (excess > 0) surplus += excess;
      else deficit += -excess;
      loadData.push({ id, excess });
    }

    const plan = this.computeReroutePlan(loadData);

    this.state.optimizationRequests.set(requestId, {
      ...request,
      status: "completed",
      totalSurplus: surplus,
      totalDeficit: deficit,
      reroutePlan: plan,
    });

    return { ok: true, value: { surplus, deficit, plan } };
  }

  private computeReroutePlan(
    loadData: { id: number; excess: number }[]
  ): { from: number; to: number; amount: number }[] {
    const plan: { from: number; to: number; amount: number }[] = [];
    const surplus = loadData.filter((e) => e.excess > 0);
    const deficit = loadData.filter((e) => e.excess < 0);

    for (const s of surplus) {
      let remaining = s.excess;
      for (const d of deficit) {
        if (remaining <= 0) break;
        const needed = -d.excess;
        if (needed <= 0) continue;
        const transfer = Math.min(remaining, needed);
        plan.push({ from: s.id, to: d.id, amount: transfer });
        remaining -= transfer;
        d.excess += transfer;
      }
    }
    return plan;
  }

  getRegion(regionId: number): Region | null {
    return this.state.regions.get(regionId) || null;
  }

  getRequest(requestId: number): OptimizationRequest | null {
    return this.state.optimizationRequests.get(requestId) || null;
  }
}

describe("OptimizationEngine", () => {
  let engine: OptimizationEngineMock;

  beforeEach(() => {
    engine = new OptimizationEngineMock();
    engine.reset();
  });

  it("registers a new region successfully", () => {
    const result = engine.registerRegion(1000, 600, 700);
    expect(result.ok).toBe(true);
    expect(typeof result.value).toBe("number");
    const regionId = result.value as number;
    const region = engine.getRegion(regionId);
    expect(region?.capacityMw).toBe(1000);
    expect(region?.currentLoadMw).toBe(600);
    expect(region?.utility).toBe("ST1UTILITY");
  });

  it("rejects duplicate region registration", () => {
    engine.registerRegion(1000, 600, 700);
    const result = engine.registerRegion(1200, 700, 800);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_DUPLICATE_REGION);
  });

  it("updates region load correctly", () => {
    const reg = engine.registerRegion(1000, 600, 700);
    const regionId = reg.value as number;
    const result = engine.updateRegionLoad(regionId, 650, 720);
    expect(result.ok).toBe(true);
    const region = engine.getRegion(regionId);
    expect(region?.currentLoadMw).toBe(650);
    expect(region?.forecastLoadMw).toBe(720);
  });

  it("grants and respects access control", () => {
    engine.caller = "ST1UTILITY";
    const reg1 = engine.registerRegion(1000, 600, 700);
    const id1 = reg1.value as number;

    engine.caller = "ST2UTILITY";
    const reg2 = engine.registerRegion(800, 500, 750);
    const id2 = reg2.value as number;

    engine.caller = "ST1UTILITY";
    engine.grantAccess("ST2UTILITY", [id1]);

    engine.caller = "ST2UTILITY";
    const result = engine.requestOptimization([id1, id2]);
    expect(result.ok).toBe(true);
  });

  it("requests optimization with valid regions", () => {
    engine.caller = "ST1UTILITY";
    const r1 = engine.registerRegion(1000, 600, 700);
    const id1 = r1.value as number;

    engine.caller = "ST2UTILITY";
    const r2 = engine.registerRegion(800, 500, 450);
    const id2 = r2.value as number;

    engine.caller = "ST1UTILITY";
    engine.grantAccess("ST2UTILITY", [id1]);

    engine.caller = "ST2UTILITY";
    const result = engine.requestOptimization([id1, id2]);
    expect(result.ok).toBe(true);
    expect(engine.state.stxTransfers.length).toBe(1);
    expect(engine.state.stxTransfers[0].amount).toBe(500);
  });

  it("rejects optimization with insufficient regions", () => {
    engine.caller = "ST1UTILITY";
    const r1 = engine.registerRegion(1000, 600, 700);
    const id1 = r1.value as number;
    const result = engine.requestOptimization([id1]);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_INSUFFICIENT_DATA);
  });

});
