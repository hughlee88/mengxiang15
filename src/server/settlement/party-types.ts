/**
 * 관계 당사자 유형 (HANDOFF 3.6 A-2). ADMIN adds / renames / deactivates types. code + resolver are immutable.
 * Deletion is only possible for types never referenced (FK RESTRICT); otherwise deactivate.
 */
import { writeAudit } from "../audit";
import { ApiError, notFound } from "../errors";
import type { Db, PartyType, Role, Tx } from "../db";
import { partyTypeCreateSchema, partyTypePatchSchema } from "./schemas";
import { partyTypeMap, type PartyTypeMap } from "./validate";

type Actor = { id: string; role: Role };
type DbLike = Db | Tx;

export function serializePartyType(p: PartyType) {
  return {
    id: p.id, code: p.code, nameKo: p.nameKo, resolver: p.resolver, active: p.active, sort: p.sort, vatOnFee: p.vatOnFee,
    createdAt: p.createdAt.toISOString(), updatedAt: p.updatedAt.toISOString(),
  };
}

export async function loadPartyTypes(db: DbLike): Promise<PartyTypeMap> {
  const list = await db.partyType.findMany({ orderBy: [{ sort: "asc" }, { code: "asc" }] });
  return partyTypeMap(list);
}

export async function listPartyTypes(db: DbLike, opts: { includeInactive?: boolean } = {}) {
  const list = await db.partyType.findMany({ where: opts.includeInactive ? {} : { active: true }, orderBy: [{ sort: "asc" }, { code: "asc" }] });
  return list.map(serializePartyType);
}

export async function createPartyType(db: Db, body: unknown, actor: Actor, ip?: string) {
  const b = partyTypeCreateSchema.parse(body);
  const exists = await db.partyType.findUnique({ where: { code: b.code } });
  if (exists) throw new ApiError(409, "PARTY_TYPE_CODE_TAKEN", "이미 쓰고 있는 코드입니다.");
  const row = await db.partyType.create({ data: { code: b.code, nameKo: b.nameKo, resolver: b.resolver, sort: b.sort ?? 0, active: b.active ?? true, vatOnFee: b.vatOnFee ?? false, createdBy: actor.id } });
  await writeAudit(db, { actor, action: "partyType.create", targetType: "party_type", targetId: row.id, after: serializePartyType(row), ip });
  return serializePartyType(row);
}

/** Where a party type is referenced by the CURRENT rules (used for warnings on deactivation). */
async function currentUsage(db: DbLike, id: string) {
  const now = new Date();
  const current = await db.feeRuleVersion.findFirst({ where: { status: "ACTIVE", effectiveFrom: { lte: now } }, orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }], include: { splitRules: true } });
  const inFeeRules = !!current && (current.remainderPartyTypeId === id || current.splitRules.some((s) => s.partyTypeId === id));
  return { inFeeRules };
}

export async function patchPartyType(db: Db, id: string, body: unknown, actor: Actor, ip?: string) {
  const b = partyTypePatchSchema.parse(body);
  const before = await db.partyType.findUnique({ where: { id } });
  if (!before) throw notFound();
  const row = await db.partyType.update({ where: { id }, data: b });
  await writeAudit(db, { actor, action: "partyType.update", targetType: "party_type", targetId: id, before: serializePartyType(before), after: serializePartyType(row), ip });
  const warnings: string[] = [];
  if (b.active === false && (await currentUsage(db, id)).inFeeRules) warnings.push("PARTY_TYPE_IN_CURRENT_RULES");
  return { item: serializePartyType(row), warnings };
}

/** Delete only if never referenced. Referenced types → 409 PARTY_TYPE_IN_USE (deactivate instead). */
export async function deletePartyType(db: Db, id: string, actor: Actor, ip?: string) {
  const row = await db.partyType.findUnique({
    where: { id },
    include: {
      _count: {
        select: { splitRules: true, remainderVersions: true, feeSplits: true, productSplitRows: true, templateRows: true, orderSplits: true, payouts: true },
      },
    },
  });
  if (!row) throw notFound();
  const used = Object.entries(row._count).filter(([, n]) => n > 0).map(([k]) => k);
  if (used.length) throw new ApiError(409, "PARTY_TYPE_IN_USE", "이력에서 쓰인 당사자 유형은 삭제할 수 없습니다. 비활성화하세요.", { referencedBy: used });
  await db.partyType.delete({ where: { id } });
  const { _count, ...plain } = row;
  void _count;
  await writeAudit(db, { actor, action: "partyType.delete", targetType: "party_type", targetId: id, before: serializePartyType(plain), ip });
}
