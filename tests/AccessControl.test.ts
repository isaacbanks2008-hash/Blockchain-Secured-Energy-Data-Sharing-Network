// AccessControl.test.ts
import { describe, it, expect, beforeEach } from "vitest";

const ERR_NOT_AUTHORIZED = 300;
const ERR_REGION_NOT_FOUND = 301;
const ERR_ALREADY_GRANTED = 302;
const ERR_GRANT_NOT_FOUND = 303;
const ERR_SELF_GRANT = 305;

interface AccessGrant {
  grantedAt: number;
  expiresAt: number;
  revoked: boolean;
  grantorNonce: number;
}

class AccessControlMock {
  state: {
    grantNonce: number;
    defaultGrantDuration: number;
    admin: string;
    accessGrants: Map<string, AccessGrant>;
    granteeRegions: Map<string, number[]>;
    regions: Set<number>;
  } = {
    grantNonce: 0,
    defaultGrantDuration: 525600,
    admin: "SP000000000000000000002Q6VF78",
    accessGrants: new Map(),
    granteeRegions: new Map(),
    regions: new Set(),
  };

  blockHeight: number = 1000;
  caller: string = "ST1GRANTER";

  constructor() {
    this.reset();
  }

  reset() {
    this.state = {
      grantNonce: 0,
      defaultGrantDuration: 525600,
      admin: "SP000000000000000000002Q6VF78",
      accessGrants: new Map(),
      granteeRegions: new Map(),
      regions: new Set([1001, 1002, 1003]),
    };
    this.blockHeight = 1000;
    this.caller = "ST1GRANTER";
  }

  private makeGrantKey(
    granter: string,
    grantee: string,
    regionId: number
  ): string {
    return `${granter}:${grantee}:${regionId}`;
  }

  private makeGranteeKey(grantee: string, granter: string): string {
    return `${grantee}:${granter}`;
  }

  get optimizationEngine() {
    return {
      getRegion: (id: number) =>
        this.state.regions.has(id) ? { utility: this.caller } : null,
    };
  }

  grantAccess(
    grantee: string,
    regionIds: number[],
    durationBlocks: number
  ): { ok: boolean; value: number | number } {
    if (this.caller === grantee) return { ok: false, value: ERR_SELF_GRANT };
    for (const id of regionIds) {
      if (!this.state.regions.has(id))
        return { ok: false, value: ERR_REGION_NOT_FOUND };
      const key = this.makeGrantKey(this.caller, grantee, id);
      if (
        this.state.accessGrants.has(key) &&
        !this.state.accessGrants.get(key)!.revoked
      ) {
        return { ok: false, value: ERR_ALREADY_GRANTED };
      }
    }

    let nonce = this.state.grantNonce;
    for (const id of regionIds) {
      const key = this.makeGrantKey(this.caller, grantee, id);
      const expiresAt = this.blockHeight + this.state.defaultGrantDuration;
      this.state.accessGrants.set(key, {
        grantedAt: this.blockHeight,
        expiresAt,
        revoked: false,
        grantorNonce: nonce,
      });
      const gkey = this.makeGranteeKey(grantee, this.caller);
      const list = this.state.granteeRegions.get(gkey) || [];
      if (!list.includes(id)) list.push(id);
      this.state.granteeRegions.set(gkey, list.slice(0, 50));
      nonce += 1;
    }
    this.state.grantNonce = nonce;
    return { ok: true, value: nonce };
  }

  grantAccessWithDuration(
    grantee: string,
    regionIds: number[],
    durationBlocks: number
  ): { ok: boolean; value: number | number } {
    if (durationBlocks <= 0) return { ok: false, value: 304 };
    if (this.caller === grantee) return { ok: false, value: ERR_SELF_GRANT };
    for (const id of regionIds) {
      if (!this.state.regions.has(id))
        return { ok: false, value: ERR_REGION_NOT_FOUND };
      const key = this.makeGrantKey(this.caller, grantee, id);
      if (
        this.state.accessGrants.has(key) &&
        !this.state.accessGrants.get(key)!.revoked
      ) {
        return { ok: false, value: ERR_ALREADY_GRANTED };
      }
    }

    let nonce = this.state.grantNonce;
    for (const id of regionIds) {
      const key = this.makeGrantKey(this.caller, grantee, id);
      const expiresAt = this.blockHeight + durationBlocks;
      this.state.accessGrants.set(key, {
        grantedAt: this.blockHeight,
        expiresAt,
        revoked: false,
        grantorNonce: nonce,
      });
      const gkey = this.makeGranteeKey(grantee, this.caller);
      const list = this.state.granteeRegions.get(gkey) || [];
      if (!list.includes(id)) list.push(id);
      this.state.granteeRegions.set(gkey, list.slice(0, 50));
      nonce += 1;
    }
    this.state.grantNonce = nonce;
    return { ok: true, value: nonce };
  }

  revokeAccess(
    grantee: string,
    regionId: number
  ): { ok: boolean; value: boolean } {
    const key = this.makeGrantKey(this.caller, grantee, regionId);
    const grant = this.state.accessGrants.get(key);
    if (!grant || grant.revoked)
      return { ok: false, value: ERR_GRANT_NOT_FOUND };
    this.state.accessGrants.set(key, { ...grant, revoked: true });
    const gkey = this.makeGranteeKey(grantee, this.caller);
    const list = (this.state.granteeRegions.get(gkey) || []).filter(
      (id) => id !== regionId
    );
    this.state.granteeRegions.set(gkey, list);
    return { ok: true, value: true };
  }

  hasActiveAccess(granter: string, grantee: string, regionId: number): boolean {
    const key = this.makeGrantKey(granter, grantee, regionId);
    const grant = this.state.accessGrants.get(key);
    return (
      grant !== undefined &&
      !grant.revoked &&
      grant.expiresAt >= this.blockHeight
    );
  }

  getGranteeRegions(grantee: string, granter: string): number[] {
    return (
      this.state.granteeRegions.get(this.makeGranteeKey(grantee, granter)) || []
    );
  }

  setDefaultGrantDuration(blocks: number): { ok: boolean; value: boolean } {
    if (this.caller !== this.state.admin) return { ok: false, value: false };
    if (blocks === 0) return { ok: false, value: false };
    this.state.defaultGrantDuration = blocks;
    return { ok: true, value: true };
  }
}

describe("AccessControl", () => {
  let contract: AccessControlMock;

  beforeEach(() => {
    contract = new AccessControlMock();
    contract.reset();
  });

  it("grants access to multiple regions", () => {
    const result = contract.grantAccess("ST2GRANTEE", [1001, 1002], 0);
    expect(result.ok).toBe(true);
    expect(contract.hasActiveAccess("ST1GRANTER", "ST2GRANTEE", 1001)).toBe(
      true
    );
    expect(contract.hasActiveAccess("ST1GRANTER", "ST2GRANTEE", 1002)).toBe(
      true
    );
    expect(contract.getGranteeRegions("ST2GRANTEE", "ST1GRANTER")).toEqual([
      1001, 1002,
    ]);
  });

  it("prevents self-grant", () => {
    const result = contract.grantAccess("ST1GRANTER", [1001], 0);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_SELF_GRANT);
  });

  it("enforces region existence", () => {
    const result = contract.grantAccess("ST2GRANTEE", [9999], 0);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_REGION_NOT_FOUND);
  });

  it("prevents duplicate active grants", () => {
    contract.grantAccess("ST2GRANTEE", [1001], 0);
    const result = contract.grantAccess("ST2GRANTEE", [1001], 0);
    expect(result.ok).toBe(false);
    expect(result.value).toBe(ERR_ALREADY_GRANTED);
  });

  it("allows re-grant after revoke", () => {
    contract.grantAccess("ST2GRANTEE", [1001], 0);
    contract.revokeAccess("ST2GRANTEE", 1001);
    const result = contract.grantAccess("ST2GRANTEE", [1001], 0);
    expect(result.ok).toBe(true);
  });

  it("respects custom duration", () => {
    contract.grantAccessWithDuration("ST2GRANTEE", [1001], 100);
    const key = contract["makeGrantKey"]("ST1GRANTER", "ST2GRANTEE", 1001);
    const grant = contract.state.accessGrants.get(key);
    expect(grant?.expiresAt).toBe(1100);
  });

  it("expires grants over time", () => {
    contract.grantAccess("ST2GRANTEE", [1001], 0);
    contract.blockHeight = 1000 + 525600 + 1;
    expect(contract.hasActiveAccess("ST1GRANTER", "ST2GRANTEE", 1001)).toBe(
      false
    );
  });

  it("revokes access correctly", () => {
    contract.grantAccess("ST2GRANTEE", [1001], 0);
    const result = contract.revokeAccess("ST2GRANTEE", 1001);
    expect(result.ok).toBe(true);
    expect(contract.hasActiveAccess("ST1GRANTER", "ST2GRANTEE", 1001)).toBe(
      false
    );
  });

  it("caps grantee region list at 50", () => {
    const regions = Array.from({ length: 60 }, (_, i) => 2000 + i);
    contract.state.regions = new Set(regions);
    const result = contract.grantAccess("ST2GRANTEE", regions.slice(0, 55), 0);
    expect(result.ok).toBe(true);
    expect(contract.getGranteeRegions("ST2GRANTEE", "ST1GRANTER").length).toBe(
      50
    );
  });

  it("admin can update default duration", () => {
    contract.caller = contract.state.admin;
    const result = contract.setDefaultGrantDuration(1000);
    expect(result.ok).toBe(true);
    expect(contract.state.defaultGrantDuration).toBe(1000);
  });
});
