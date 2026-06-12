<script lang="ts" setup>
import type { ITimelineLine, ShowStyle, TimelineConfigValues } from "@/types/timeline";
import { computed } from "vue";
import { completeIcon } from "@/resources/logic/status";
import { parseAction } from "@/store/timeline";
import { chineseToIcon } from "@/utils/chineseToIcon";
import { getIconSrcByPath, handleImgError } from "@/utils/xivapi";

type TimelineDisplayMode = "list" | "focus";

const props = defineProps<{
  config: TimelineConfigValues;
  lines: ITimelineLine[];
  runtime: number;
  showStyle: ShowStyle;
  displayMode?: TimelineDisplayMode;
}>();

interface ActionFragment {
  type: "text" | "action";
  content: string;
  repeat?: boolean;
}

// 将 Timeline 文本解析为片段，避免使用 v-html
function parseToFragments(text: string): ActionFragment[] {
  const res = text.replaceAll(/^["'“”]|["'“”]$/g, "");
  const matches = [...parseAction(res)];
  const fragments: ActionFragment[] = [];

  let lastIndex = 0;
  for (const match of matches) {
    if (match.index! > lastIndex) {
      fragments.push({
        type: "text",
        content: res.slice(lastIndex, match.index!),
      });
    }
    fragments.push({
      type: "action",
      content: match.groups?.name || "",
      repeat: !!match.groups?.repeat,
    });
    lastIndex = match.index! + match[0].length;
  }

  if (lastIndex < res.length) {
    fragments.push({ type: "text", content: res.slice(lastIndex) });
  }

  return fragments;
}

function getSkillImage(name: string): string {
  const icon = `/i/${completeIcon(chineseToIcon(name) ?? 405)}.png`;
  return getIconSrcByPath(icon);
}

function stripTimelineQuotes(text?: string) {
  return String(text || "").replaceAll(/^["'“”]|["'“”]$/g, "");
}

function isTeamMitigationLine(text?: string) {
  const normalized = stripTimelineQuotes(text);
  const actionCount = [...parseAction(normalized)].length;
  return /减伤/.test(normalized) || (normalized.includes(":") && actionCount >= 2);
}

const visibleLines = computed(() => {
  const transitionHold = Number(props.showStyle["--tras-duration"] ?? 1);
  const candidates = props.lines
    .map((item, index) => {
      const secondsLeft = item.time - props.runtime;
      return {
        index,
        item,
        secondsLeft,
        isTeamMitigation: isTeamMitigationLine(item.action),
      };
    })
    .filter(
      ({ item, secondsLeft }) =>
        item.show &&
        secondsLeft > 0 - props.config.hold - transitionHold &&
        secondsLeft <= props.config.displayDuration,
    );

  if (props.displayMode !== "focus") return candidates;

  const activeCandidates = candidates.filter(
    ({ secondsLeft }) => secondsLeft > 0 - props.config.hold,
  );
  const nextTeamMitigation = activeCandidates.find((line) => line.isTeamMitigation);
  const nextLine = nextTeamMitigation ?? activeCandidates[0] ?? candidates[0];
  return nextLine ? [nextLine] : [];
});
</script>

<template>
  <ul
    v-if="visibleLines.length"
    class="loadedTimelines"
    :class="{ 'focus-mode': displayMode === 'focus' }"
    :style="showStyle"
  >
    <li
      v-for="line in visibleLines"
      :key="line.index"
      :class="{
        upcoming: line.secondsLeft <= config.discoloration,
        fade: line.secondsLeft <= 0 - config.hold,
        passed: line.secondsLeft <= 0,
        'team-mitigation': line.isTeamMitigation,
      }"
    >
      <aside
        :style="{
          right: `${Math.max(line.secondsLeft / config.displayDuration, 0) * 100}%`,
        }"
      />
      <section>
        <span class="action-container">
          <template
            v-for="(fragment, fIdx) in parseToFragments(line.item.action ?? '')"
            :key="fIdx"
          >
            <template v-if="fragment.type === 'action'">
              <div class="skill_icon">
                <img
                  :src="getSkillImage(fragment.content)"
                  loading="lazy"
                  @error="handleImgError"
                />
              </div>
              <span v-if="fragment.repeat" class="skill-name">{{ fragment.content }}</span>
            </template>
            <span v-else class="text-fragment">{{ fragment.content }}</span>
          </template>
        </span>
        <span class="countdown">{{ line.secondsLeft.toFixed(1) }}</span>
      </section>
    </li>
  </ul>
</template>

<style lang="scss">
::-webkit-scrollbar {
  display: none !important;
}
</style>

<style lang="scss" scoped>
* {
  box-sizing: border-box;
}
$timelineWitdh: 180;
$fontSize: 18;
$opacity: 0.33;
$normalScale: 0.5;
$upComingScale: 1;
$trasDuration: 1;
.countdown {
  text-align: right;
}
.loadedTimelines {
  zoom: var(--timeline-zoom, 1);
  width: calc(1px * var(--timeline-width, $timelineWitdh));
  max-width: 100vw;
  list-style-type: none;
  color: white;
  text-shadow:
    -1px 0 1px #000,
    0 1px 1px #000,
    1px 0 1px #000,
    0 -1px 1px #000;
  font-family: "Microsoft Yahei UI";
  margin: 0em;
  padding: 0em 0.5em;
  display: flex;
  flex-direction: column;
  gap: 2px;
  li {
    overflow: hidden;
    background-color: rgb(20, 22, 25);
    border: 1px solid #000;
    border-radius: 3px;
    box-sizing: border-box;
    position: relative;
    opacity: var(--opacity, $opacity);
    transition-duration: calc(var(--tras-duration, $trasDuration) * 1s);
    min-height: calc(48px * var(--normal-scale, $normalScale));
    height: auto;
    --row-scale: var(--normal-scale, $normalScale);
    &.fade {
      animation: myfade calc(var(--tras-duration, $trasDuration) * 1s) 1 forwards !important;
      min-height: calc(48px * var(--up-coming-scale, $upComingScale));
    }
    @keyframes myfade {
      0% {
        opacity: 1;
      }
      50% {
        opacity: 0;
      }
      100% {
        opacity: 0;
      }
    }
    &.passed {
      // > aside {
      > * {
        animation: passed 0.34s 2 alternate;
      }
      // }
      @keyframes passed {
        0% {
          filter: drop-shadow(0px 0px 0px black);
        }
        100% {
          filter: drop-shadow(1px 2px 3px black);
        }
      }
    }
    &.upcoming {
      font-family: "SmartisanHei", "微软雅黑";
      opacity: 1;
      font-weight: bold;
      transition-property: all;
      transition-duration: calc(var(--tras-duration, $trasDuration) * 1s);
      transition-timing-function: ease;
      min-height: calc(48px * var(--up-coming-scale, $upComingScale));
      --row-scale: var(--up-coming-scale, $upComingScale);
      aside {
        background-color: rgb(255, 136, 136);
      }
    }
    > aside {
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background-color: #88f;
      z-index: 0;
      pointer-events: none;
    }
    section {
      min-height: inherit;
      position: relative;
      z-index: 1;
      display: flex;
      flex-wrap: wrap;
      justify-content: flex-start;
      align-items: center;
      gap: 4px 8px;
      padding: 2px 10px 2px 5px;
      font-size: calc(var(--font-size, $fontSize) * var(--row-scale) * 1px);
      line-height: 1.2;
      .action-container {
        flex: 1 1 12em;
        min-width: 0;
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 2px 3px;
        white-space: normal;
        overflow: visible;
      }
      .skill-name {
        max-width: min(7em, 100%);
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .text-fragment {
        flex: 0 1 auto;
        min-width: 0;
        white-space: normal;
        overflow-wrap: anywhere;
      }
      .countdown {
        flex: 0 0 auto;
        min-width: 3.8em;
        margin-left: auto;
        padding-right: 0.2em;
        text-align: right;
        font-variant-numeric: tabular-nums;
      }
      .skill_icon {
        position: relative;
        flex: 0 0 calc(48px * var(--row-scale));
        width: calc(48px * var(--row-scale));
        height: calc(48px * var(--row-scale));
        transition-property: all;
        transition-duration: calc(var(--tras-duration, $trasDuration) * 1s);
        transition-timing-function: ease;
        img {
          display: inline-block;
          position: absolute;
          width: calc(40px * var(--row-scale));
          height: calc(40px * var(--row-scale));
          top: calc(4px * var(--row-scale));
          left: calc(4px * var(--row-scale));
          z-index: 1;
          background-size: contain;
          background-repeat: no-repeat;
          background-position: 0 0;
          transition-property: all;
          transition-duration: calc(var(--tras-duration, $trasDuration) * 1s);
          transition-timing-function: ease;
        }
        &::after {
          content: "";
          background: url(@/assets/frame.png) no-repeat;
          background-size: cover;
          width: calc(48px * var(--row-scale));
          height: calc(48px * var(--row-scale));
          display: inline-block;
          position: absolute;
          z-index: 2;
          transition-property: all;
          transition-duration: calc(var(--tras-duration, $trasDuration) * 1s);
          transition-timing-function: ease;
        }
      }
    }
    &.team-mitigation {
      section {
        padding-right: 8px;
      }
      .action-container {
        gap: 3px;
      }
      .skill-name {
        max-width: 5.5em;
      }
    }
  }

  &.focus-mode {
    width: 100%;
    padding: 0.25em;
    gap: 4px;

    li {
      min-height: 76px;
      border-left: 4px solid #ff8a8a;
      border-radius: 4px;
      --row-scale: var(--up-coming-scale, $upComingScale);
    }

    li section {
      align-items: stretch;
      gap: 8px 12px;
      padding: 6px 10px 6px 8px;
      font-size: calc(var(--font-size, $fontSize) * var(--row-scale) * 1px);
    }

    .action-container {
      align-content: center;
      gap: 4px 6px;
    }

    .countdown {
      min-width: 4.4em;
      display: flex;
      align-items: center;
      justify-content: flex-end;
      border-left: 1px solid rgba(255, 255, 255, 0.25);
      font-size: calc(var(--font-size, $fontSize) * var(--row-scale) * 1px);
      font-weight: 800;
    }
  }
}
</style>
