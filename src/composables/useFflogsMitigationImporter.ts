import type { FFIcon } from "@/types/fflogs";
import type {
  CastEvent,
  Enemy,
  Fight,
  FflogsjsonCast,
  FflogsjsonDamageTaken,
  FflogsjsonReport,
  Friendly,
  TakenEvent,
} from "@/types/fflogs2";
import type {
  EncounterCandidate,
  MitigationRow,
  PartyMember,
  PlayerActionRecord,
} from "@/types/mitigation";
import type { DamageType } from "@/utils/flags";
import { DEFAULT_JOB_SORT_ORDER } from "@/resources/jobSortOrder";
import { getActionChinese } from "@/resources/logic/actionChinese";
import { keigennSkills } from "@/resources/keigennSkillResource";
import { createActionId } from "@/utils/actionId";
import { CacheManager } from "@/utils/cacheManager";
import { buildPartyColumnKey, EXTREME_DAMAGE_THRESHOLD } from "@/utils/mitigationConstants";
import { formatTime } from "@/utils/time";
import Util from "@/utils/util";

interface ParsedFflogsUrl {
  code: string;
  fight: string;
}

interface FflogsImportOptions {
  url: string;
  apiKey: string;
}

export interface FflogsMitigationEncounter extends EncounterCandidate {
  rows: MitigationRow[];
  playerActions: PlayerActionRecord[];
}

interface RawFflogsDamageEvent {
  timestamp: number;
  id: string;
  name: string;
  amount: number;
  estimatedRaw: number;
  type: DamageType;
  sourceId: string;
  sourceName: string;
  targetId: string;
  targetName: string;
}

interface GroupedFflogsDamageEvents {
  firstTimestamp: number;
  id: string;
  name: string;
  events: RawFflogsDamageEvent[];
}

interface CastMatch {
  abilityId: string;
  timestamp: number;
  duration?: number;
}

const EVENT_GROUP_WINDOW_MS = 1000;
const CAST_MATCH_LOOKBACK_MS = 35000;
const FFLOGS_API_BASE = "https://cn.fflogs.com/v1";

const fflogsCache = new CacheManager({
  key: "souma-fflogs-mitigation-cache",
  maxSize: 4 * 1024 * 1024,
  cleanupRatio: 0.25,
});

const validSkillIds = new Set<number>();
keigennSkills.forEach((skill) => validSkillIds.add(skill.id));

function getCache<T>(key: string): T | null {
  const cached = fflogsCache.get<any>(key);
  if (!cached) return null;
  try {
    return JSON.parse(cached) as T;
  } catch {
    return null;
  }
}

function setCache<T>(key: string, data: T, ttl = 3 * 24 * 60 * 60 * 1000): void {
  const cache = {
    data,
    expire: Date.now() + ttl,
  };
  fflogsCache.set(key, JSON.stringify(cache), ttl);
}

function isCacheValid(cache: { data: any; expire: number }) {
  return cache && cache.expire > Date.now();
}

function parseFflogsReportUrl(value: string): ParsedFflogsUrl | null {
  const normalized = value.trim();
  const codeMatch =
    normalized.match(/\/reports\/(?<code>(?:a:)?[A-Za-z0-9]{16,})/) ||
    normalized.match(/^(?<code>(?:a:)?[A-Za-z0-9]{16,})(?:$|[#?&])/);
  const fightMatch = normalized.match(/[?#&]fight=(?<fight>\d+|last)\b/);
  const code = codeMatch?.groups?.code;
  const fight = fightMatch?.groups?.fight;
  if (!code || !fight) return null;
  return { code, fight };
}

async function fetchJsonWithCache<T>(url: string, cacheKey: string): Promise<T> {
  const cached = getCache<{ data: T; expire: number }>(cacheKey);
  if (cached && isCacheValid(cached)) return cached.data;

  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);

  const data = (await response.json()) as T;
  setCache(cacheKey, data);
  return data;
}

function buildEventUrl(
  view: "casts" | "damage-done",
  code: string,
  params: Record<string, string | number | undefined>,
) {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === "") return;
    search.set(key, String(value));
  });
  return `${FFLOGS_API_BASE}/report/events/${view}/${code}?${search.toString()}`;
}

async function fetchPagedEvents<T>(
  view: "casts" | "damage-done",
  code: string,
  apiKey: string,
  params: {
    start: number;
    end: number;
    hostility?: 0 | 1;
    sourceid?: number;
  },
) {
  const events: T[] = [];
  let nextStart = params.start;

  while (nextStart < params.end) {
    const pageUrl = buildEventUrl(view, code, {
      start: nextStart,
      end: params.end,
      hostility: params.hostility,
      sourceid: params.sourceid,
      api_key: apiKey,
    });
    const cacheKey = `events:${view}:${code}:${nextStart}:${params.end}:${params.hostility ?? ""}:${
      params.sourceid ?? ""
    }`;
    const page = await fetchJsonWithCache<
      (FflogsjsonCast | FflogsjsonDamageTaken) & { nextPageTimestamp?: number }
    >(pageUrl, cacheKey);
    events.push(...((page.events || []) as T[]));

    const nextPageTimestamp = Number(page.nextPageTimestamp || 0);
    if (
      !Number.isFinite(nextPageTimestamp) ||
      nextPageTimestamp <= nextStart ||
      nextPageTimestamp >= params.end
    ) {
      break;
    }
    nextStart = nextPageTimestamp;
  }

  return events;
}

function isFriendlyInFight(friendly: Friendly, fightId: number) {
  return friendly.fights.some((fight) => fight.id === fightId);
}

function getPartyFromReport(report: FflogsjsonReport, fight: Fight) {
  const party = report.friendlies
    .filter((friendly) => friendly.icon !== "LimitBreak" && friendly.icon !== "NPC")
    .filter((friendly) => isFriendlyInFight(friendly, fight.id))
    .map((friendly) => {
      const jobEnum = Util.iconToJobEnum(friendly.icon as FFIcon);
      return {
        id: String(friendly.id),
        name: friendly.name,
        job: jobEnum,
        level: 100,
      } satisfies PartyMember;
    })
    .filter((member) => member.job > 0);

  return party.sort((a, b) => {
    const aOrder = DEFAULT_JOB_SORT_ORDER.indexOf(a.job);
    const bOrder = DEFAULT_JOB_SORT_ORDER.indexOf(b.job);
    return (aOrder < 0 ? Number.MAX_SAFE_INTEGER : aOrder) - (bOrder < 0 ? Number.MAX_SAFE_INTEGER : bOrder);
  });
}

function getBossSourceIds(report: FflogsjsonReport, fight: Fight) {
  return report.enemies
    .filter((enemy) => enemy.fights.some((enemyFight) => enemyFight.id === fight.id))
    .filter((enemy) => enemy.type === "Boss" || enemy.type === "NPC")
    .map((enemy) => enemy.id);
}

function getEntityNameById<T extends Friendly | Enemy>(items: T[], id: number) {
  return items.find((item) => item.id === id)?.name || "";
}

function getPartyJobNameById(partyMembersMap: Map<string, PartyMember>, id: string) {
  const member = partyMembersMap.get(id);
  if (!member) return "玩家";
  return Util.jobToFullName(Util.jobEnumToJob(member.job)).simple1 || member.name || "玩家";
}

function resolveDamageType(abilityType: number | undefined): DamageType {
  if (abilityType === 1024) return "magic";
  if (abilityType === 32) return "darkness";
  return "physics";
}

function getDamageAmount(event: TakenEvent) {
  const amount = Number(event.amount || 0);
  return Number.isFinite(amount) && amount > 0 ? amount : 0;
}

function getEstimatedRawDamage(event: TakenEvent) {
  const explicitRaw = Number(event.unmitigatedAmount || 0);
  const reconstructed =
    getDamageAmount(event) +
    Number(event.absorbed || 0) +
    Number(event.mitigated || 0) +
    Number(event.blocked || 0);
  const safeRaw = Math.max(explicitRaw, reconstructed, getDamageAmount(event));
  return Number.isFinite(safeRaw) && safeRaw > 0 ? Math.round(safeRaw) : 0;
}

function toRawDamageEvents(
  damageEvents: TakenEvent[],
  report: FflogsjsonReport,
  party: PartyMember[],
) {
  const partyIds = new Set(party.map((member) => member.id));
  const partyMembersMap = new Map(party.map((member) => [member.id, member] as const));

  return damageEvents
    .filter((event) => event.type === "damage" || event.type === "calculateddamage")
    .filter((event) => event.targetIsFriendly && partyIds.has(String(event.targetID)))
    .filter((event) => !event.sourceIsFriendly)
    .map((event) => {
      const actionId = String(event.ability?.guid || "");
      const actionName = getActionChinese(event.ability?.guid) || event.ability?.name || "Unknown";
      const amount = getDamageAmount(event);
      const targetId = String(event.targetID);
      const sourceName =
        getEntityNameById(report.enemies, event.sourceID) ||
        getEntityNameById(report.friendlies, event.sourceID) ||
        "Unknown";
      return {
        timestamp: event.timestamp,
        id: actionId,
        name: actionName,
        amount,
        estimatedRaw: getEstimatedRawDamage(event),
        type: resolveDamageType(event.ability?.type),
        sourceId: String(event.sourceID),
        sourceName,
        targetId,
        targetName: getPartyJobNameById(partyMembersMap, targetId),
      } satisfies RawFflogsDamageEvent;
    })
    .filter((event) => !!event.id && event.amount > 0);
}

function normalizeCastDuration(rawDuration: number | undefined) {
  const duration = Number(rawDuration || 0);
  if (!Number.isFinite(duration) || duration <= 0) return undefined;
  return duration > 1000 ? duration / 1000 : duration;
}

function buildCastMatches(castEvents: CastEvent[]) {
  const matches: CastMatch[] = [];
  castEvents
    .filter((event) => event.type === "begincast" || event.type === "cast")
    .forEach((event) => {
      const abilityId = String(event.ability?.guid || "");
      if (!abilityId) return;

      const duration = normalizeCastDuration(event.duration);
      matches.push({
        abilityId,
        timestamp: event.timestamp,
        ...(duration !== undefined ? { duration } : {}),
      });
    });

  return matches.sort((a, b) => a.timestamp - b.timestamp);
}

function resolveCastDurationForGroup(group: GroupedFflogsDamageEvents, casts: CastMatch[]) {
  let best: CastMatch | null = null;
  for (const cast of casts) {
    if (cast.abilityId !== group.id) continue;
    if (cast.timestamp > group.firstTimestamp) continue;
    if (group.firstTimestamp - cast.timestamp > CAST_MATCH_LOOKBACK_MS) continue;
    if (!best || cast.timestamp > best.timestamp) best = cast;
  }
  if (!best) return undefined;

  const elapsed = (group.firstTimestamp - best.timestamp) / 1000;
  const explicitDuration = best.duration;
  if (explicitDuration && explicitDuration > 0) return explicitDuration.toFixed(2);
  if (elapsed >= 1 && elapsed <= CAST_MATCH_LOOKBACK_MS / 1000) return elapsed.toFixed(2);
  return undefined;
}

function calculateMedian(arr: number[]): number {
  if (arr.length === 0) return 0;

  const sorted = arr.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0
    ? sorted[mid] || 0
    : ((sorted[mid - 1] || 0) + (sorted[mid] || 0)) / 2;
}

function calculateAverage(arr: number[]): number {
  if (arr.length === 0) return 0;
  const sum = arr.reduce((acc, value) => acc + value, 0);
  return sum / arr.length;
}

function addPrepullRows(rows: MitigationRow[], importKeySeed: string) {
  const prepullTimes = [-30, -25, -20, -15, -10, -5, 0];
  for (const timestamp of prepullTimes) {
    const exists = rows.some((row) => Math.abs(row.timestamp - timestamp) < 0.001);
    if (exists) continue;

    rows.push({
      key: `fflogs_prepull_${importKeySeed}_${timestamp}`,
      timestamp,
      action: "Prepull",
      actionId: "",
      source: "",
      damageType: "physics",
      rawDamage: 0,
      targetCount: 1,
      isAOE: false,
      isTB: false,
      isShare: false,
      targets: [],
      targetIds: [],
      rawLines: [],
      flags: [],
      damageDetails: [],
    });
  }
}

function buildRowsFromDamageEvents(
  rawEvents: RawFflogsDamageEvent[],
  fight: Fight,
  party: PartyMember[],
  enemyCasts: CastMatch[],
) {
  const partyMembersMap = new Map(party.map((member) => [member.id, member] as const));
  const partySize = Math.max(1, party.length || 8);
  const grouped: GroupedFflogsDamageEvents[] = [];
  const groupedByStableKey = new Map<string, GroupedFflogsDamageEvents[]>();
  const sortedRawEvents = rawEvents.slice().sort((a, b) => a.timestamp - b.timestamp);

  for (const event of sortedRawEvents) {
    const stableKey = event.id;
    const groupList = groupedByStableKey.get(stableKey) || [];
    const previousGroup = groupList.at(-1);
    if (
      previousGroup &&
      event.timestamp - previousGroup.firstTimestamp <= EVENT_GROUP_WINDOW_MS
    ) {
      previousGroup.events.push(event);
      continue;
    }

    const nextGroup: GroupedFflogsDamageEvents = {
      firstTimestamp: event.timestamp,
      id: event.id,
      name: event.name,
      events: [event],
    };
    groupList.push(nextGroup);
    groupedByStableKey.set(stableKey, groupList);
    grouped.push(nextGroup);
  }

  const importKeySeed = createActionId();
  const rowDrafts: Array<
    Omit<MitigationRow, "isAOE" | "isTB" | "isShare"> & {
      localIsAOE: boolean;
      localIsTB: boolean;
      localIsShare: boolean;
    }
  > = [];

  const sortedGroups = grouped.slice().sort((a, b) => a.firstTimestamp - b.firstTimestamp);
  for (let groupIndex = 0; groupIndex < sortedGroups.length; groupIndex += 1) {
    const group = sortedGroups[groupIndex];
    if (!group) continue;

    const targetsSet = new Set(group.events.map((event) => event.targetId));
    const uniqueTargetsById = new Map<string, string>();
    group.events.forEach((event) => {
      if (!uniqueTargetsById.has(event.targetId)) uniqueTargetsById.set(event.targetId, event.targetName);
    });

    const targetsByTimestamp = new Map<number, Set<string>>();
    group.events.forEach((event) => {
      const bucket = targetsByTimestamp.get(event.timestamp);
      if (bucket) {
        bucket.add(event.targetId);
        return;
      }
      targetsByTimestamp.set(event.timestamp, new Set([event.targetId]));
    });

    const estimatedRawDamages = group.events.map((event) => event.estimatedRaw);
    const normalizedDamages = group.events.map((event) => {
      let raw = event.estimatedRaw;
      const member = partyMembersMap.get(event.targetId);
      if (member && Util.isTankJob(Util.jobEnumToJob(member.job))) raw = Math.round(raw / 0.8);
      return raw;
    });

    const simultaneousHitCount = Math.max(
      0,
      ...Array.from(targetsByTimestamp.values(), (bucket) => bucket.size),
    );
    const hitCount = simultaneousHitCount;
    const isAOE = hitCount >= Math.min(4, partySize);

    const damagesForBaseline = isAOE ? normalizedDamages : estimatedRawDamages;
    const nonSpecialDamages = damagesForBaseline.filter(
      (damage) => Number.isFinite(damage) && damage > 0 && damage <= EXTREME_DAMAGE_THRESHOLD,
    );
    const baselinePool =
      nonSpecialDamages.length > 0
        ? nonSpecialDamages
        : damagesForBaseline.filter((damage) => Number.isFinite(damage) && damage > 0);
    const medianDamage = calculateMedian(baselinePool);
    const maxDamage = baselinePool.length > 0 ? Math.max(...baselinePool) : 0;
    const outlierRatio = medianDamage > 0 ? maxDamage / medianDamage : 0;
    const hasDamageOutlier = hitCount >= 2 && outlierRatio >= 2;

    const filteredDamages = baselinePool.filter((damage) => {
      if (medianDamage <= 0) return true;
      return damage <= 2 * medianDamage;
    });
    const baselineCandidates = filteredDamages.length > 0 ? filteredDamages : baselinePool;
    const baselineRawDamage =
      baselineCandidates.length > 0 ? Math.round(calculateAverage(baselineCandidates)) : 0;

    const targetThresholds = group.events.map((event) => {
      const member = partyMembersMap.get(event.targetId);
      return member && Util.isTankJob(Util.jobEnumToJob(member.job)) ? 200000 : 250000;
    });
    const baselineThreshold = targetThresholds.length > 0 ? Math.max(...targetThresholds) : 0;
    const allTargetsHighDamage =
      estimatedRawDamages.length > 0
        ? estimatedRawDamages.every(
            (damage, index) => damage >= (targetThresholds[index] || 0) || damage === 0,
          )
        : false;
    const hasExtremeDamage = estimatedRawDamages.some(
      (damage) => damage > EXTREME_DAMAGE_THRESHOLD,
    );
    const isTBTargetCount = hitCount === 1 || hitCount === 2;
    const isTB =
      !isAOE &&
      isTBTargetCount &&
      !hasDamageOutlier &&
      !hasExtremeDamage &&
      baselineRawDamage > baselineThreshold &&
      allTargetsHighDamage;
    const isShare = !isAOE && !isTB && hitCount >= 2;

    const normalizedTime = (group.firstTimestamp - fight.start_time) / 1000;
    if (normalizedTime < -30) continue;
    const castTime = resolveCastDurationForGroup(group, enemyCasts);
    const castSeconds = castTime !== undefined ? Number.parseFloat(castTime) : Number.NaN;

    const damageDetails = group.events.map((event) => ({
      target: event.targetName,
      targetId: event.targetId,
      damage: event.amount,
      flag: "fflogs",
      estimatedRaw: event.estimatedRaw,
    }));

    rowDrafts.push({
      key: `fflogs_${importKeySeed}_${group.id}_${group.firstTimestamp}_${groupIndex}`,
      timestamp: normalizedTime,
      action: group.name,
      actionId: group.id,
      source: group.events[0]?.sourceName || "Unknown",
      damageType: group.events[0]?.type || "physics",
      rawDamage: baselineRawDamage,
      targetCount: Math.max(1, targetsSet.size),
      targets: [...uniqueTargetsById.values()],
      targetIds: [...uniqueTargetsById.keys()],
      damageDetails,
      castTime,
      castStartTime: Number.isFinite(castSeconds) ? normalizedTime - castSeconds : undefined,
      rawLines: [],
      flags: [],
      localIsAOE: isAOE,
      localIsTB: isTB,
      localIsShare: isShare,
    });
  }

  const actionTypeStateById = new Map<
    string,
    { isAOE: boolean; isTB: boolean; isShare: boolean }
  >();
  rowDrafts.forEach((draft) => {
    const state = actionTypeStateById.get(draft.actionId) || {
      isAOE: false,
      isTB: false,
      isShare: false,
    };
    if (draft.localIsAOE) state.isAOE = true;
    if (draft.localIsTB) state.isTB = true;
    if (draft.localIsShare) state.isShare = true;
    actionTypeStateById.set(draft.actionId, state);
  });

  const rows: MitigationRow[] = rowDrafts.map((draft) => {
    const { localIsAOE, localIsTB, localIsShare, ...row } = draft;
    const state = actionTypeStateById.get(draft.actionId) || {
      isAOE: localIsAOE,
      isTB: localIsTB,
      isShare: localIsShare,
    };
    return {
      ...row,
      isAOE: state.isAOE,
      isTB: !state.isAOE && !state.isShare && state.isTB,
      isShare: !state.isAOE && state.isShare,
    };
  });

  addPrepullRows(rows, importKeySeed);
  return rows.sort((a, b) => a.timestamp - b.timestamp);
}

function buildPlayerActionsFromCasts(castEvents: CastEvent[], fight: Fight, party: PartyMember[]) {
  const columnKeyByPartyId = new Map<string, string>();
  party.forEach((member, index) => {
    columnKeyByPartyId.set(member.id, buildPartyColumnKey(index, member.id));
  });

  const actionKeys = new Set<string>();
  const actions: PlayerActionRecord[] = [];
  castEvents
    .filter((event) => event.type === "cast")
    .sort((a, b) => a.timestamp - b.timestamp)
    .forEach((event) => {
      const sourceId = String(event.sourceID);
      const columnKey = columnKeyByPartyId.get(sourceId);
      const skillId = Number(event.ability?.guid || 0);
      if (!columnKey || !validSkillIds.has(skillId)) return;

      const actionKey = `${sourceId}_${skillId}_${event.timestamp}`;
      if (actionKeys.has(actionKey)) return;
      actionKeys.add(actionKey);

      actions.push({
        id: createActionId(),
        timestamp: (event.timestamp - fight.start_time) / 1000,
        columnKey,
        skillId,
      });
    });

  return actions;
}

async function fetchEnemyEvents(
  report: FflogsjsonReport,
  fight: Fight,
  code: string,
  apiKey: string,
) {
  const bossSourceIds = getBossSourceIds(report, fight);
  const damagePages = await Promise.all(
    bossSourceIds.map((sourceid) =>
      fetchPagedEvents<TakenEvent>("damage-done", code, apiKey, {
        start: fight.start_time,
        end: fight.end_time,
        hostility: 1,
        sourceid,
      }),
    ),
  );
  const castPages = await Promise.all(
    bossSourceIds.map((sourceid) =>
      fetchPagedEvents<CastEvent>("casts", code, apiKey, {
        start: fight.start_time,
        end: fight.end_time,
        hostility: 1,
        sourceid,
      }),
    ),
  );

  return {
    damageEvents: damagePages.flat(),
    castEvents: castPages.flat(),
  };
}

async function fetchPartyCastEvents(
  fight: Fight,
  party: PartyMember[],
  code: string,
  apiKey: string,
) {
  const pages = await Promise.all(
    party.map((member) =>
      fetchPagedEvents<CastEvent>("casts", code, apiKey, {
        start: fight.start_time,
        end: fight.end_time,
        hostility: 0,
        sourceid: Number(member.id),
      }),
    ),
  );
  return pages.flat();
}

async function importFflogsEncounter(
  options: FflogsImportOptions,
): Promise<FflogsMitigationEncounter> {
  const parsed = parseFflogsReportUrl(options.url);
  if (!parsed) throw new Error("请填写包含 fight 参数的 FFLogs 战斗链接");

  const apiKey = options.apiKey.trim();
  if (!apiKey) throw new Error("请填写 FFLogs V1 Key");

  const reportUrl = `${FFLOGS_API_BASE}/report/fights/${parsed.code}?api_key=${encodeURIComponent(
    apiKey,
  )}`;
  const report = await fetchJsonWithCache<FflogsjsonReport>(reportUrl, `fights:${parsed.code}`);
  const fightIndex =
    parsed.fight === "last" ? report.fights.length - 1 : Number.parseInt(parsed.fight, 10) - 1;
  const fight = report.fights[fightIndex];
  if (!fight) throw new Error("未找到链接中指定的战斗");

  const party = getPartyFromReport(report, fight);
  if (party.length === 0) throw new Error("该战斗没有可识别的队伍成员");

  const [{ damageEvents, castEvents: enemyCastEvents }, partyCastEvents] = await Promise.all([
    fetchEnemyEvents(report, fight, parsed.code, apiKey),
    fetchPartyCastEvents(fight, party, parsed.code, apiKey),
  ]);

  const rawDamageEvents = toRawDamageEvents(damageEvents, report, party);
  if (rawDamageEvents.length === 0) throw new Error("未从 FFLogs 中解析到敌方对队伍造成的伤害");

  const rows = buildRowsFromDamageEvents(rawDamageEvents, fight, party, buildCastMatches(enemyCastEvents));
  const playerActions = buildPlayerActionsFromCasts(partyCastEvents, fight, party);
  const title = report.title || fight.name || "FFLogs";
  const zoneName = fight.zoneName || fight.name || title;

  return {
    id: `fflogs_${parsed.code}_${fight.id}_${createActionId()}`,
    zoneId: fight.zoneID ?? report.zone ?? null,
    zoneName: `${zoneName} - ${title}`,
    startTime: fight.start_time,
    endTime: fight.end_time,
    durationStr: formatTime((fight.end_time - fight.start_time) / 1000),
    lines: [],
    party,
    rows,
    playerActions,
  };
}

export function useFflogsMitigationImporter() {
  fflogsCache.clearExpired();

  return {
    importFflogsEncounter,
  };
}
