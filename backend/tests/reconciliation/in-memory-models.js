// Minimal in-memory model doubles matching the Mongoose methods used by
// ReconciliationService, DatabaseReader, and RepairService.

function matches(doc, query = {}) {
  for (const [key, cond] of Object.entries(query)) {
    if (key === "$or" && Array.isArray(cond)) {
      if (!cond.some((sub) => matches(doc, sub))) return false;
      continue;
    }
    const val = doc[key];
    if (cond && typeof cond === "object" && !Array.isArray(cond) && !(cond instanceof Date)) {
      if ("$in" in cond && !cond.$in.includes(val)) return false;
      if ("$ne" in cond && val === cond.$ne) return false;
      if ("$lte" in cond && !(val <= cond.$lte)) return false;
    } else if (val !== cond) {
      return false;
    }
  }
  return true;
}

class MemoryQuery {
  constructor(items) {
    this.items = items;
  }
  sort(spec) {
    const entries = Object.entries(spec || {});
    if (entries.length) {
      this.items = [...this.items].sort((a, b) => {
        for (const [k, dir] of entries) {
          if (a[k] < b[k]) return dir >= 0 ? -1 : 1;
          if (a[k] > b[k]) return dir >= 0 ? 1 : -1;
        }
        return 0;
      });
    }
    return this;
  }
  skip(n) { this.items = this.items.slice(n); return this; }
  limit(n) { this.items = this.items.slice(0, n); return this; }
  lean() { return Promise.resolve(this.items.map((d) => ({ ...d }))); }
  then(resolve, reject) { return Promise.resolve(this.items).then(resolve, reject); }
}

function makeModel(name, { appendOnly = false, failWrite = null } = {}) {
  const rows = [];

  function wrapDoc(raw) {
    const doc = { ...raw };
    doc.toObject = () => {
      const copy = { ...doc };
      delete copy.toObject;
      delete copy.save;
      return copy;
    };
    doc.save = async () => {
      if (failWrite && failWrite(name, "save", doc)) throw new Error(`Injected ${name} write failure`);
      const idx = rows.findIndex((r) => r === raw);
      const plain = doc.toObject();
      if (idx >= 0) {
        Object.assign(rows[idx], plain);
      } else {
        rows.push(plain);
      }
      return doc;
    };
    return doc;
  }

  return {
    _rows: rows,
    find(query = {}) {
      return new MemoryQuery(rows.filter((r) => matches(r, query)).map(wrapDoc));
    },
    findOne(query = {}) {
      const found = rows.find((r) => matches(r, query));
      const res = found ? wrapDoc(found) : null;
      return {
        lean: () => Promise.resolve(found ? { ...found } : null),
        then: (resolve, reject) => Promise.resolve(res).then(resolve, reject),
      };
    },
    countDocuments(query = {}) {
      return Promise.resolve(rows.filter((r) => matches(r, query)).length);
    },
    async create(data) {
      if (failWrite && failWrite(name, "create", data)) throw new Error(`Injected ${name} write failure`);
      const raw = { ...data };
      rows.push(raw);
      return wrapDoc(raw);
    },
    async findOneAndUpdate(filter, update, opts = {}) {
      if (appendOnly) throw new Error(`${name} is append-only and cannot be modified or deleted`);
      if (failWrite && failWrite(name, "findOneAndUpdate", update)) throw new Error(`Injected ${name} write failure`);
      let found = rows.find((r) => matches(r, filter));
      const patch = update.$set ? { ...update.$set } : { ...update };
      if (!found) {
        if (!opts.upsert) return null;
        found = { ...filter, ...patch };
        rows.push(found);
      } else {
        Object.assign(found, patch);
      }
      return wrapDoc(found);
    },
    async updateOne() {
      if (appendOnly) throw new Error(`${name} is append-only and cannot be modified or deleted`);
      return { modifiedCount: 0 };
    },
    async deleteOne(filter) {
      if (appendOnly) throw new Error(`${name} is append-only and cannot be modified or deleted`);
      const idx = rows.findIndex((r) => matches(r, filter));
      if (idx >= 0) {
        rows.splice(idx, 1);
        return { deletedCount: 1 };
      }
      return { deletedCount: 0 };
    },
  };
}

function createInMemoryEnv({ failWrite = null } = {}) {
  const models = {
    Property: makeModel("Property", { failWrite }),
    Holding: makeModel("Holding", { failWrite }),
    Epoch: makeModel("Epoch", { failWrite }),
    Transaction: makeModel("Transaction", { failWrite }),
    IndexerCheckpoint: makeModel("IndexerCheckpoint", { failWrite }),
    ReconciliationRun: makeModel("ReconciliationRun", { failWrite }),
    ReconciliationDiscrepancy: makeModel("ReconciliationDiscrepancy", { failWrite }),
    ReconciliationAuditLog: makeModel("ReconciliationAuditLog", { appendOnly: true, failWrite }),
  };

  const activeLocks = new Map();
  const lockProvider = {
    async acquire(lockKey, ownerId, ttlMs) {
      const now = Date.now();
      const cur = activeLocks.get(lockKey);
      if (cur && cur.expiresAt > now && cur.ownerId !== ownerId) {
        return { acquired: false, lock: cur };
      }
      const lock = { lockKey, ownerId, expiresAt: now + ttlMs };
      activeLocks.set(lockKey, lock);
      return { acquired: true, lock };
    },
    async release(lockKey, ownerId) {
      const cur = activeLocks.get(lockKey);
      if (cur && cur.ownerId === ownerId) {
        activeLocks.delete(lockKey);
        return true;
      }
      return false;
    },
  };

  return { models, lockProvider, activeLocks };
}

module.exports = { createInMemoryEnv, makeModel };
