import { Ionicons } from "@expo/vector-icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { useRouter, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import {
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Vibration,
  View,
} from "react-native";
import Animated, { FadeIn, FadeInDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Line } from "react-native-svg";

import {
  ApiError,
  deleteAssignment,
  fetchAssignments,
  fetchOverdueAssignments,
  fetchUserStats,
  ORIGIN,
  qk,
  resolveMediaUrl,
  toggleAssignment,
} from "@/api/client";
import type { Assignment, LeaderboardEntry } from "@/api/types";
import {
  AssignmentImageCarousel,
  isImageAttachment,
} from "@/components/AssignmentImageCarousel";
import { ImageViewer, type ViewerImage } from "@/components/ImageViewer";
import { AssignmentCardSkeleton } from "@/components/Skeleton";
import { AreaChart, Donut, SegmentedBar } from "@/components/charts";
import { SchoolStatusStrip } from "@/components/SchoolStatusStrip";
import { Screen } from "@/components/Screen";
import { SelectSheet, type SelectOption } from "@/components/SelectSheet";
import { AppText, Avatar } from "@/components/ui";
import {
  Corners,
  IconTile,
  Kicker,
  MonoLabel,
  Panel,
  PulseDot,
} from "@/components/webui";
import { useBellSchedule } from "@/hooks/useBellSchedule";
import { useNow } from "@/hooks/useNow";
import { countdownTone, dueCountdown, type Bell } from "@/lib/bell";
import { DAY_MS, formatDue, fmtNum, parseDue } from "@/lib/format";
import { isStaff } from "@/lib/roles";
import { SUBJECT_LIST, categoryGroup, categoryItemLabel, subjectName } from "@/lib/subjects";
import { useAuthStore } from "@/store/auth";
import {
  colors,
  fonts,
  radius,
  screenGutter,
  spacing,
  tabBarReserve,
} from "@/theme/tokens";

type Status = "all" | "active" | "done";
type Sort = "newest" | "oldest" | "deadline";
type ViewMode = "list" | "grid";
type Tone = "red" | "yellow" | "none";

const STATUS_FILTERS: { key: Status; label: string }[] = [
  { key: "all", label: "همه" },
  { key: "active", label: "انجام‌نشده" },
  { key: "done", label: "انجام‌شده" },
];

const CATEGORY_OPTIONS: SelectOption[] = [
  { value: "", label: "همه دسته‌ها" },
  { value: "homework", label: "تکلیف‌ها" },
  { value: "exam", label: "امتحان" },
  { value: "project", label: "پروژه عملی" },
];

const SUBJECT_OPTIONS: SelectOption[] = [
  { value: "", label: "همه درس‌ها" },
  ...SUBJECT_LIST.map((subject) => ({
    value: subject.id,
    label: subject.name,
    description: subject.teacher,
  })),
];

const SORT_OPTIONS: SelectOption[] = [
  { value: "newest", label: "جدیدترین ابتدا" },
  { value: "oldest", label: "قدیمی‌ترین ابتدا" },
  { value: "deadline", label: "نزدیک‌ترین ددلاین" },
];

const TONE_DOT: Record<Tone, string> = {
  red: "#ef4444",
  yellow: "#eab308",
  none: "rgba(255,255,255,0.40)",
};

const CHIP: Record<Tone, { border: string; bg: string; text: string }> = {
  red: { border: "rgba(239,68,68,0.30)", bg: "rgba(239,68,68,0.10)", text: "#fca5a5" },
  yellow: { border: "rgba(234,179,8,0.25)", bg: "rgba(234,179,8,0.10)", text: "#fde047" },
  none: { border: "rgba(255,255,255,0.12)", bg: "rgba(255,255,255,0.04)", text: colors.textSoft },
};

const SURFACE_BORDER: Record<Tone, string> = {
  red: "rgba(239,68,68,0.35)",
  yellow: "rgba(234,179,8,0.25)",
  none: "rgba(255,255,255,0.10)",
};

/* ------------------------------------------------------------------ */
/* helpers                                                            */
/* ------------------------------------------------------------------ */

/**
 * «مهلت مؤثر» = شروع زنگی که درسِ تکلیف در روز مهلت دارد؛ همان عددی که روی
 * کارت و صفحهٔ جزئیات نمایش داده می‌شود. مرتب‌سازی هم بر همین پایه است.
 */
function alignedDeadline(item: Assignment, now: number, bells: Bell[]): number {
  if (!item.due_date) return Number.POSITIVE_INFINITY;
  const countdown = dueCountdown(item.due_date, now, bells, item.subject_id);
  return countdown ? countdown.alignedDueMs : Number.POSITIVE_INFINITY;
}

function CreatedBadge({ name }: { name: string | null }) {
  if (!name) return null;
  return (
    <View style={styles.creatorBadge}>
      <PulseDot size={4} tone={colors.white} glow={false} />
      <AppText numberOfLines={1} color={colors.textSoft} style={{ fontSize: 9, lineHeight: 13 }}>
        ساخته شده توسط: {name}
      </AppText>
    </View>
  );
}

function CompletedStack({ users }: { users: Assignment["completed_by_users"] }) {
  if (users.length === 0) return null;
  return (
    <View style={styles.stack} accessibilityLabel="انجام‌دهندگان">
      {users.slice(0, 5).map((person, index) => (
        <Avatar
          key={`${person.id}-${index}`}
          name={person.username ?? "?"}
          size="xs"
          style={[styles.stackAvatar, index > 0 && { marginRight: -6 }]}
        />
      ))}
      {users.length > 5 ? (
        <AppText ltr color={colors.faint} style={{ fontSize: 9.5, lineHeight: 14, marginRight: 4 }}>
          +{fmtNum(users.length - 5)}
        </AppText>
      ) : null}
    </View>
  );
}

function ToggleButton({
  assignment,
  busy,
  onPress,
}: {
  assignment: Assignment;
  busy: boolean;
  onPress: () => void;
}) {
  if (assignment.is_reminder_only) {
    return (
      <View
        style={[
          styles.toggle,
          {
            backgroundColor: "rgba(245, 158, 11, 0.12)",
            borderColor: "rgba(245, 158, 11, 0.3)",
          },
        ]}
      >
        <Ionicons name="notifications-outline" size={12} color="#f59e0b" />
        <AppText
          color="#f59e0b"
          style={{ fontFamily: fonts.semibold, fontSize: 11, lineHeight: 16 }}
        >
          فقط یادآوری
        </AppText>
      </View>
    );
  }
  const done = assignment.is_completed_by_me;
  const label = done ? "برگرداندن" : assignment.category === "exam" ? "خوندم" : "انجام دادم";
  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [
        styles.toggle,
        done ? styles.toggleDone : styles.toggleOpen,
        pressed && { opacity: 0.8 },
        busy && { opacity: 0.5 },
      ]}
    >
      <Ionicons name="checkmark" size={12} color={done ? colors.success : colors.textSoft} />
      <AppText
        color={done ? colors.success : colors.textSoft}
        style={{ fontFamily: fonts.semibold, fontSize: 11, lineHeight: 16 }}
      >
        {label}
      </AppText>
    </Pressable>
  );
}

/* ------------------------------------------------------------------ */
/* Assignment card                                                    */
/* ------------------------------------------------------------------ */

function AssignmentCard({
  assignment,
  view,
  now,
  bells,
  canManage,
  busy,
  onOpen,
  onToggle,
  onEdit,
  onDelete,
  onOpenImage,
}: {
  assignment: Assignment;
  view: ViewMode;
  now: number;
  bells: Bell[];
  canManage: boolean;
  busy: boolean;
  onOpen: () => void;
  onToggle: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onOpenImage?: (assignment: Assignment, index: number) => void;
}) {
  const done = assignment.is_completed_by_me;
  const countdown = done
    ? null
    : dueCountdown(assignment.due_date, now, bells, assignment.subject_id);
  const tone = done ? "none" : countdownTone(countdown);
  const group = categoryGroup(assignment.category);
  const icon: ComponentProps<typeof Ionicons>["name"] =
    assignment.category === "exam" ? "school" : "clipboard";
  const chip = CHIP[tone];
  const countdownText = done
    ? "تحویل شده"
    : countdown
      ? countdown.overdue || countdown.dayDiff < 0
        ? countdown.label
        : countdown.short
      : "بدون مهلت";

  const countdownBadge = (
    <View style={styles.countdownWrap}>
      <View style={{ gap: 2, alignItems: "flex-start", minWidth: 0 }}>
        <View style={[styles.chip, { borderColor: chip.border, backgroundColor: chip.bg }]}>
          <Ionicons name="alarm-outline" size={11} color={chip.text} />
          <AppText
            numberOfLines={1}
            color={chip.text}
            style={{ fontFamily: fonts.bold, fontSize: 10.5, lineHeight: 15 }}
          >
            {countdownText}
          </AppText>
        </View>
        {!done && countdown?.periodNote ? (
          <AppText
            numberOfLines={1}
            color={colors.faint}
            style={{ fontSize: 9, lineHeight: 13, paddingHorizontal: 4 }}
          >
            {countdown.periodNote}
          </AppText>
        ) : null}
      </View>
    </View>
  );

  const editButton = canManage ? (
    <Pressable
      onPress={onEdit}
      style={styles.cardIconButton}
      accessibilityRole="button"
      accessibilityLabel="ویرایش تکلیف"
      hitSlop={4}
    >
      <Ionicons name="pencil" size={14} color={colors.faint} />
    </Pressable>
  ) : null;

  const deleteButton = canManage ? (
    <Pressable
      onPress={onDelete}
      style={styles.cardIconButton}
      accessibilityRole="button"
      accessibilityLabel="حذف تکلیف"
      hitSlop={4}
    >
      <Ionicons name="trash-outline" size={14} color={colors.faint} />
    </Pressable>
  ) : null;

  if (view === "grid") {
    return (
      <Pressable
        onPress={onOpen}
        style={({ pressed }) => [
          styles.gridCard,
          { borderColor: SURFACE_BORDER[tone] },
          pressed && { opacity: 0.94 },
        ]}
        accessibilityRole="button"
        accessibilityLabel={assignment.title}
      >
        <Corners />
        <View style={[styles.gridEdge, { backgroundColor: TONE_DOT[tone] }]} />

        <AssignmentImageCarousel
          attachments={assignment.attachments}
          height={136}
          onImagePress={(idx) => onOpenImage?.(assignment, idx)}
        />

        <View style={styles.gridHead}>
          <View style={{ flexDirection: "row-reverse", alignItems: "center", gap: 8, flexShrink: 1 }}>
            <IconTile name={icon} size={32} iconSize={15} tone={done ? colors.faint : colors.white} />
            <AppText
              numberOfLines={1}
              color={colors.textSoft}
              style={{ fontFamily: fonts.semibold, fontSize: 11, lineHeight: 16 }}
            >
              {group?.label ?? "بدون دسته"}
              {assignment.subtype ? (
                <AppText color={colors.faint}> · {categoryItemLabel(assignment.subtype)}</AppText>
              ) : null}
            </AppText>
          </View>
          {countdownBadge}
        </View>

        <AppText
          numberOfLines={2}
          color={done ? colors.faint : colors.white}
          style={[
            {
              fontFamily: fonts.black,
              fontSize: 16,
              lineHeight: 24,
              marginTop: 4,
            },
            done ? { textDecorationLine: "line-through" } : null,
          ]}
        >
          {assignment.title}
        </AppText>

        {assignment.description ? (
          <AppText
            numberOfLines={2}
            color={colors.textSoft}
            style={{ fontSize: 12, lineHeight: 20, marginTop: 6 }}
          >
            {assignment.description}
          </AppText>
        ) : null}

        <View style={{ gap: 6, marginTop: 10 }}>
          <View style={styles.metaLine}>
            <Ionicons name="book-outline" size={12} color={colors.faint} />
            <AppText
              numberOfLines={1}
              color={colors.textSoft}
              style={{ fontFamily: fonts.bold, fontSize: 13, lineHeight: 19, flexShrink: 1 }}
            >
              {subjectName(assignment.subject_id, assignment.course) || "بدون درس"}
            </AppText>
          </View>
          <View style={styles.metaLine}>
            <Ionicons name="calendar-outline" size={12} color={colors.faint} style={{ opacity: 0.7 }} />
            <AppText numberOfLines={1} color={colors.faint} style={{ fontSize: 11.5, lineHeight: 17, flexShrink: 1 }}>
              {formatDue(assignment.due_date)}
            </AppText>
          </View>
        </View>

        <View style={styles.gridFooter}>
          <CompletedStack users={assignment.completed_by_users} />
          <ToggleButton assignment={assignment} busy={busy} onPress={onToggle} />
          {editButton}
          {deleteButton}
        </View>
      </Pressable>
    );
  }

  return (
    <Pressable
      onPress={onOpen}
      style={({ pressed }) => [
        styles.listCard,
        { borderColor: SURFACE_BORDER[tone] },
        pressed && { opacity: 0.94 },
      ]}
      accessibilityRole="button"
      accessibilityLabel={assignment.title}
    >
      <Corners />
      <View style={[styles.listEdge, { backgroundColor: TONE_DOT[tone] }]} />

      <AssignmentImageCarousel
        attachments={assignment.attachments}
        height={180}
        onImagePress={(idx) => onOpenImage?.(assignment, idx)}
      />

      <View style={styles.listTop}>
        <IconTile
          name={icon}
          size={44}
          iconSize={18}
          tone={done ? colors.faint : colors.white}
        />

        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={{ flexDirection: "row-reverse", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <AppText
              numberOfLines={2}
              color={done ? colors.faint : colors.white}
              style={[
                { fontFamily: fonts.black, fontSize: 15, lineHeight: 23, flexShrink: 1 },
                done ? { textDecorationLine: "line-through" } : null,
              ]}
            >
              {assignment.title}
            </AppText>
            <CreatedBadge name={assignment.creator_username} />
          </View>

          {assignment.description ? (
            <AppText
              numberOfLines={2}
              color={colors.textSoft}
              style={{ fontSize: 12, lineHeight: 20, marginTop: 2 }}
            >
              {assignment.description}
            </AppText>
          ) : null}

          <View style={styles.metaWrap}>
            <AppText numberOfLines={1} color={colors.faint} style={{ fontSize: 11, lineHeight: 17 }}>
              {group?.label ?? "بدون دسته"}
              {assignment.subtype ? (
                <AppText color={colors.faint}> · {categoryItemLabel(assignment.subtype)}</AppText>
              ) : null}
            </AppText>
            <View style={styles.metaLine}>
              <Ionicons name="book-outline" size={12} color={colors.faint} />
              <AppText
                numberOfLines={1}
                color={colors.textSoft}
                style={{ fontFamily: fonts.bold, fontSize: 12, lineHeight: 18, flexShrink: 1 }}
              >
                {subjectName(assignment.subject_id, assignment.course) || "بدون درس"}
              </AppText>
            </View>
            <View style={styles.metaLine}>
              <Ionicons name="calendar-outline" size={11} color={colors.faint} style={{ opacity: 0.7 }} />
              <AppText numberOfLines={1} color={colors.faint} style={{ fontSize: 11, lineHeight: 17, flexShrink: 1 }}>
                {formatDue(assignment.due_date)}
              </AppText>
            </View>
          </View>
        </View>
      </View>

      <View style={styles.listFooter}>
        {countdownBadge}
        <CompletedStack users={assignment.completed_by_users} />
        <ToggleButton assignment={assignment} busy={busy} onPress={onToggle} />
        {editButton}
        {deleteButton}
        <View style={{ flex: 1 }} />
        <Ionicons name="chevron-back" size={16} color={colors.faint} />
      </View>
    </Pressable>
  );
}

/* ------------------------------------------------------------------ */
/* Dashboard panels                                                   */
/* ------------------------------------------------------------------ */

function PanelTitle({
  label,
  title,
  icon,
  accessory,
}: {
  label: string;
  title: string;
  icon: ComponentProps<typeof Ionicons>["name"];
  accessory?: ReactNode;
}) {
  return (
    <View style={styles.panelHead}>
      <View style={{ flexDirection: "row-reverse", alignItems: "center", gap: 8 }}>
        <IconTile name={icon} size={32} iconSize={15} tone={colors.textSoft} />
        <View style={{ minWidth: 0 }}>
          <MonoLabel>{label}</MonoLabel>
          <AppText style={{ fontFamily: fonts.bold, fontSize: 16, lineHeight: 23 }}>{title}</AppText>
        </View>
      </View>
      {accessory}
    </View>
  );
}

function WorkloadPanel({ items, now }: { items: Assignment[]; now: number }) {
  const { data, total } = useMemo(() => {
    const base = new Date(now);
    const day0 = new Date(base.getFullYear(), base.getMonth(), base.getDate()).getTime();
    const counts = new Map<number, number>();
    for (const item of items) {
      if (item.is_completed_by_me) continue;
      const due = parseDue(item.due_date);
      if (!due) continue;
      const dueDay = new Date(due.getFullYear(), due.getMonth(), due.getDate()).getTime();
      const offset = Math.round((dueDay - day0) / DAY_MS);
      if (offset >= 0 && offset <= 6) counts.set(offset, (counts.get(offset) ?? 0) + 1);
    }
    const points = Array.from({ length: 7 }, (_, index) => {
      const date = new Date(day0);
      date.setDate(date.getDate() + index);
      return {
        label: date.toLocaleDateString("fa-IR-u-nu-latn", { weekday: "short" }),
        value: counts.get(index) ?? 0,
      };
    });
    return { data: points, total: points.reduce((sum, point) => sum + point.value, 0) };
  }, [items, now]);

  return (
    <Panel corners contentStyle={styles.panelPad} style={{ marginBottom: 16 }}>
      <PanelTitle label="// WORKLOAD" title="روند مهلت‌های ۷ روز آینده" icon="calendar-outline" accessory={
        <View style={styles.badge}>
          <Ionicons name="calendar-outline" size={11} color={colors.textSoft} />
          <AppText color={colors.textSoft} style={{ fontSize: 10, lineHeight: 14 }}>
            {fmtNum(total)} مهلت پیشِ رو
          </AppText>
        </View>
      } />

      {total === 0 ? (
        <View style={styles.chartEmpty}>
          <AppText color={colors.faint} style={{ fontSize: 11 }}>
            مهلتی برای هفت روز آینده ثبت نشده
          </AppText>
        </View>
      ) : (
        <>
          <View style={{ direction: "ltr" }}>
            <AreaChart data={data} height={150} unit="تکلیف" />
          </View>
          <View style={styles.axisRow}>
            {data.map((point, index) => (
              <AppText
                key={`${point.label}-${index}`}
                align="center"
                color="rgba(255,255,255,0.45)"
                style={{ fontSize: 9.5, lineHeight: 14, flex: 1 }}
              >
                {point.label}
              </AppText>
            ))}
          </View>
        </>
      )}
    </Panel>
  );
}

function SubjectsPanel({ items }: { items: Assignment[] }) {
  const [selected, setSelected] = useState<number | null>(null);

  const slices = useMemo(() => {
    const palette = ["#fafafa", "#a5b4fc", "#6ee7b7", "#e4e4e7", "#f87171", "#94a3b8"];
    const counts = new Map<string, { total: number; completed: number }>();
    for (const item of items) {
      if (!item.subject_id) continue;
      const entry = counts.get(item.subject_id) ?? { total: 0, completed: 0 };
      entry.total += 1;
      if (item.is_completed_by_me) entry.completed += 1;
      counts.set(item.subject_id, entry);
    }
    const ranked = [...counts.entries()].sort((a, b) => b[1].total - a[1].total);
    const top = ranked.slice(0, 5);
    const rest = ranked.slice(5).reduce(
      (acc, [, stat]) => ({
        total: acc.total + stat.total,
        completed: acc.completed + stat.completed,
      }),
      { total: 0, completed: 0 }
    );
    const result = top.map(([id, stat], index) => ({
      label: subjectName(id) || id,
      value: stat.total,
      completed: stat.completed,
      color: palette[index % palette.length],
    }));
    if (rest.total > 0) {
      result.push({
        label: "سایر درس‌ها",
        value: rest.total,
        completed: rest.completed,
        color: palette[5],
      });
    }
    return result;
  }, [items]);

  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  const active = selected !== null ? slices[selected] ?? null : null;
  const activePercent = active && active.value > 0
    ? Math.round((active.completed / active.value) * 100)
    : 0;

  // مختصات لمس‌شده از هندسهٔ دونات حساب می‌شود تا کال‌اوت دقیقاً کنار همان
  // برش ظاهر شود و یک خط رابط از لبهٔ حلقه به کارت وصل شود.
  const [donutOffset, setDonutOffset] = useState({ x: 0, y: 0 });
  const activeAngle = useMemo(() => {
    if (selected === null) return null;
    const totalValue = slices.reduce((sum, slice) => sum + slice.value, 0);
    if (totalValue <= 0) return null;
    let before = 0;
    for (let index = 0; index < selected; index += 1) {
      before += slices[index]?.value ?? 0;
    }
    return ((before + (slices[selected]?.value ?? 0) / 2) / totalValue) * 360;
  }, [selected, slices]);

  const rad = ((activeAngle ?? 0) * Math.PI) / 180;
  const ringPoint = {
    x: donutOffset.x + DONUT_SIZE / 2 + DONUT_RING * Math.sin(rad),
    y: donutOffset.y + DONUT_SIZE / 2 - DONUT_RING * Math.cos(rad),
  };
  const calloutTop =
    donutOffset.y +
    Math.max(
      0,
      Math.min(
        DONUT_SIZE - CALLOUT_HEIGHT,
        DONUT_SIZE / 2 - DONUT_RING * Math.cos(rad) - CALLOUT_HEIGHT / 2
      )
    );
  const calloutLeft = Math.max(
    0,
    donutOffset.x - CALLOUT_GAP - CALLOUT_WIDTH
  );
  const anchorPoint = {
    x: calloutLeft + CALLOUT_WIDTH,
    y: calloutTop + CALLOUT_HEIGHT / 2,
  };

  return (
    <Panel corners contentStyle={styles.panelPad} style={{ marginBottom: 16 }}>
      <PanelTitle label="// SUBJECTS" title="توزیع بر اساس درس" icon="book-outline" accessory={
        <View style={styles.badge}>
          <Ionicons name="book-outline" size={11} color={colors.textSoft} />
          <AppText color={colors.textSoft} style={{ fontSize: 10, lineHeight: 14 }}>
            {fmtNum(slices.length)} درس
          </AppText>
        </View>
      } />

      {total === 0 ? (
        <View style={styles.chartEmpty}>
          <AppText color={colors.faint} style={{ fontSize: 11 }}>
            تکلیفی با درس مشخص ثبت نشده
          </AppText>
        </View>
      ) : (
        <View style={styles.subjectsRow}>
          <View
            style={{ width: DONUT_SIZE, height: DONUT_SIZE, alignItems: "center", justifyContent: "center" }}
            onLayout={(event) => {
              const { x, y } = event.nativeEvent.layout;
              setDonutOffset((current) =>
                current.x === x && current.y === y ? current : { x, y }
              );
            }}
          >
            <Donut
              slices={slices}
              size={DONUT_SIZE}
              thickness={DONUT_THICKNESS}
              centerValue={fmtNum(total)}
              centerLabel="کل تکلیف"
              onSlicePress={(index) => {
                void Haptics.selectionAsync().catch(() => undefined);
                setSelected((current) => (current === index ? null : index));
              }}
            />
            <View style={styles.donutCenter} pointerEvents="none">
              <AppText ltr style={{ fontFamily: fonts.black, fontSize: 20, lineHeight: 27 }}>
                {fmtNum(total)}
              </AppText>
              <AppText color={colors.faint} style={{ fontSize: 9, lineHeight: 13 }}>
                کل تکلیف
              </AppText>
            </View>
          </View>

          <View style={{ flex: 1, minWidth: 0, gap: 8 }}>
            {slices.map((slice, index) => (
              <Pressable
                key={slice.label}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => undefined);
                  setSelected((current) => (current === index ? null : index));
                }}
                style={({ pressed }) => [styles.legendRow, pressed && { opacity: 0.7 }]}
                accessibilityRole="button"
                accessibilityLabel={`جزئیات ${slice.label}`}
              >
                <View style={[styles.legendDot, { backgroundColor: slice.color }]} />
                <AppText numberOfLines={1} color={colors.textSoft} style={{ fontSize: 11, flex: 1 }}>
                  {slice.label}
                </AppText>
                <AppText ltr color={colors.white} style={{ fontFamily: fonts.bold, fontSize: 12 }}>
                  {fmtNum(slice.value)}
                </AppText>
              </Pressable>
            ))}
          </View>

          {active ? (
            <>
              {/* لمس هر جای دیگر (یا برش دیگر) کال‌اوت را می‌بندد. */}
              <Pressable
                style={StyleSheet.absoluteFill}
                onPress={() => setSelected(null)}
                accessibilityLabel="بستن جزئیات درس"
              />
              <Svg
                pointerEvents="none"
                width="100%"
                height="100%"
                style={StyleSheet.absoluteFill}
              >
                <Line
                  x1={ringPoint.x}
                  y1={ringPoint.y}
                  x2={anchorPoint.x}
                  y2={anchorPoint.y}
                  stroke="rgba(255,255,255,0.38)"
                  strokeWidth={1}
                />
              </Svg>
              <Animated.View
                entering={FadeIn.duration(150)}
                style={[styles.donutCallout, { left: calloutLeft, top: calloutTop }]}
              >
                <View style={styles.donutCalloutHead}>
                  <View style={[styles.legendDot, { backgroundColor: active.color }]} />
                  <AppText
                    numberOfLines={1}
                    style={{ fontFamily: fonts.bold, fontSize: 10.5, lineHeight: 15, flex: 1 }}
                  >
                    {active.label}
                  </AppText>
                </View>
                <View style={styles.donutCalloutStats}>
                  <AppText ltr style={{ fontFamily: fonts.black, fontSize: 13, lineHeight: 18 }}>
                    {fmtNum(active.value)}
                  </AppText>
                  <AppText color={colors.faint} style={{ fontSize: 9, lineHeight: 13 }}>
                    تکلیف
                  </AppText>
                  <View style={{ flex: 1 }} />
                  <AppText ltr color={colors.textSoft} style={{ fontFamily: fonts.bold, fontSize: 10, lineHeight: 14 }}>
                    {`${fmtNum(active.completed)} انجام‌شده · ${fmtNum(activePercent)}%`}
                  </AppText>
                </View>
                <View style={styles.subjectSheetTrack}>
                  <View
                    style={[
                      styles.subjectSheetFill,
                      { width: `${activePercent}%`, backgroundColor: active.color },
                    ]}
                  />
                </View>
              </Animated.View>
            </>
          ) : null}
        </View>
      )}
    </Panel>
  );
}

const DONUT_SIZE = 132;
const DONUT_THICKNESS = 20;
const DONUT_RING = (DONUT_SIZE - DONUT_THICKNESS) / 2;
const CALLOUT_WIDTH = 118;
const CALLOUT_HEIGHT = 74;
const CALLOUT_GAP = 8;

function ActivityPanel({
  completed,
  total,
  percentage,
  onPress,
}: {
  completed: number;
  total: number;
  /** Server value from `compute_user_stats` (completion ratio + upload bonus). */
  percentage?: number;
  onPress: () => void;
}) {
  const pending = Math.max(0, total - completed);
  const rawPct = total > 0 ? Math.round((completed / total) * 100) : 0;
  const pct = Math.round(Math.max(0, Math.min(100, percentage ?? rawPct)));

  return (
    <Panel corners onPress={onPress} contentStyle={styles.panelPad} style={{ marginBottom: 16 }} accessibilityLabel="وضعیت تکالیف">
      <PanelTitle label="// ACTIVITY" title="وضعیت تکالیف" icon="arrow-up-outline" />

      <View style={{ marginTop: 8 }}>
        <View style={styles.activityTop}>
          <AppText ltr style={{ fontFamily: fonts.black, fontSize: 30, lineHeight: 36, fontVariant: ["tabular-nums"] }}>
            {fmtNum(pct)}%
          </AppText>
          <AppText color={colors.faint} style={{ fontSize: 11 }}>
            {fmtNum(completed)} از {fmtNum(total)} انجام شده
          </AppText>
        </View>
        <View style={styles.activityTrack}>
          <View style={[styles.activityFill, { width: `${pct}%` }]} />
        </View>
        <View style={styles.activityLegend}>
          <View style={styles.legendRow}>
            <Ionicons name="checkmark-circle" size={14} color={colors.success} />
            <AppText color={colors.textSoft} style={{ fontSize: 11, flex: 1 }}>
              انجام‌شده
            </AppText>
            <AppText ltr style={{ fontFamily: fonts.bold, fontSize: 12 }}>
              {fmtNum(completed)}
            </AppText>
          </View>
          <View style={styles.legendRow}>
            <Ionicons name="ellipse-outline" size={14} color="rgba(255,255,255,0.45)" />
            <AppText color={colors.textSoft} style={{ fontSize: 11, flex: 1 }}>
              باقی‌مانده
            </AppText>
            <AppText ltr style={{ fontFamily: fonts.bold, fontSize: 12 }}>
              {fmtNum(pending)}
            </AppText>
          </View>
        </View>
      </View>
    </Panel>
  );
}

function TypesPanel({ items }: { items: Assignment[] }) {
  const { homework, exam, project, total } = useMemo(() => {
    const examCount = items.filter((item) => item.category === "exam").length;
    const projectCount = items.filter(
      (item) => item.category !== "exam" && item.subtype === "practical"
    ).length;
    const homeworkCount = items.filter(
      (item) => item.category !== "exam" && item.subtype !== "practical"
    ).length;
    return {
      homework: homeworkCount,
      exam: examCount,
      project: projectCount,
      total: homeworkCount + examCount + projectCount,
    };
  }, [items]);

  const rows = [
    { label: "تکلیف", value: homework, color: "#f4f4f5", icon: "clipboard-outline" as const },
    { label: "امتحان", value: exam, color: "#a1a1aa", icon: "school-outline" as const },
    { label: "پروژه", value: project, color: "#52525b", icon: "layers-outline" as const },
  ];

  return (
    <Panel corners contentStyle={styles.panelPad} style={{ marginBottom: 16 }}>
      <PanelTitle label="// TYPES" title="ترکیب تکالیف" icon="layers-outline" accessory={
        <View style={styles.badge}>
          <AppText color={colors.textSoft} style={{ fontSize: 10, lineHeight: 14 }}>
            {fmtNum(total)} ITEM
          </AppText>
        </View>
      } />

      {total === 0 ? (
        <View style={styles.chartEmpty}>
          <AppText color={colors.faint} style={{ fontSize: 11 }}>
            هنوز تکلیفی ثبت نشده
          </AppText>
        </View>
      ) : (
        <View style={{ gap: 12 }}>
          <SegmentedBar
            height={12}
            slices={rows.map((row) => ({ label: row.label, value: row.value, color: row.color }))}
          />
          {rows.map((row) => (
            <View key={row.label} style={styles.legendRow}>
              <Ionicons name={row.icon} size={14} color={row.color} />
              <AppText color={colors.textSoft} style={{ fontSize: 11, flex: 1 }}>
                {row.label}
              </AppText>
              <AppText ltr style={{ fontFamily: fonts.bold, fontSize: 12 }}>
                {fmtNum(row.value)}
              </AppText>
              <AppText
                ltr
                color={colors.faint}
                style={{ fontSize: 9, width: 30, textAlign: "left", fontVariant: ["tabular-nums"] }}
              >
                {fmtNum(Math.round((row.value / total) * 100))}%
              </AppText>
            </View>
          ))}
        </View>
      )}
    </Panel>
  );
}

function DeadlinesPanel({
  items,
  now,
  bells,
  onOpen,
}: {
  items: Assignment[];
  now: number;
  bells: Bell[];
  onOpen: (id: number) => void;
}) {
  return (
    <Panel corners contentStyle={styles.panelPad} style={{ marginBottom: 16 }}>
      <PanelTitle label="// DEADLINES" title="مهلت‌های نزدیک" icon="time-outline" accessory={
        <IconTile name="calendar-outline" size={32} iconSize={15} tone={colors.white} />
      } />

      {items.length === 0 ? (
        <AppText align="center" color={colors.faint} style={{ fontSize: 11, paddingVertical: 24 }}>
          مهلت نزدیکی ثبت نشده
        </AppText>
      ) : (
        <View style={{ gap: 6 }}>
          {items.map((item) => {
            const countdown = dueCountdown(item.due_date, now, bells, item.subject_id);
            const tone = countdownTone(countdown);
            return (
              <Pressable
                key={item.id}
                onPress={() => onOpen(item.id)}
                style={({ pressed }) => [
                  styles.deadlineRow,
                  { borderColor: tone === "none" ? colors.white12 : CHIP[tone].border },
                  pressed && { backgroundColor: colors.white05 },
                ]}
                accessibilityRole="button"
              >
                <View style={[styles.deadlineDot, { backgroundColor: TONE_DOT[tone] }]} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <AppText
                    numberOfLines={1}
                    color={colors.white}
                    style={{ fontFamily: fonts.bold, fontSize: 11.5, lineHeight: 17 }}
                  >
                    {item.title}
                  </AppText>
                  <AppText numberOfLines={1} color={colors.faint} style={{ fontSize: 10, lineHeight: 15 }}>
                    {subjectName(item.subject_id, item.course) || "بدون درس"}
                  </AppText>
                </View>
                <AppText
                  numberOfLines={1}
                  color={tone === "red" ? colors.danger : tone === "yellow" ? colors.dueYellowText : colors.textSoft}
                  style={{ fontFamily: fonts.semibold, fontSize: 10, lineHeight: 15, flexShrink: 0, maxWidth: 110 }}
                >
                  {countdown
                    ? countdown.overdue
                      ? "گذشته"
                      : countdown.short
                    : "بدون مهلت"}
                </AppText>
              </Pressable>
            );
          })}
        </View>
      )}
    </Panel>
  );
}

/* ------------------------------------------------------------------ */
/* Screen                                                             */
/* ------------------------------------------------------------------ */

export default function AssignmentsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const user = useAuthStore((state) => state.user);
  const now = useNow(30_000);
  const { bells } = useBellSchedule();
  const staff = isStaff(user);

  const [filter, setFilter] = useState<Status>("all");
  const [category, setCategory] = useState("");
  const [subject, setSubject] = useState("");
  const [sort, setSort] = useState<Sort>("newest");
  const [view, setView] = useState<ViewMode>("list");
  const [toast, setToast] = useState<string | null>(null);
  const [sheet, setSheet] = useState<"category" | "subject" | "sort" | null>(null);
  const [viewerState, setViewerState] = useState<{
    visible: boolean;
    images: ViewerImage[];
    index: number;
  }>({ visible: false, images: [], index: 0 });
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const handleOpenImage = (item: Assignment, index: number) => {
    const imageAttachments = item.attachments?.filter(isImageAttachment) ?? [];
    if (imageAttachments.length === 0) return;
    const viewerImages: ViewerImage[] = imageAttachments.map((att) => ({
      src: resolveMediaUrl(att.file_url),
      alt: att.file_name,
      downloadUrl: `${ORIGIN}/api/attachments/${att.id}/download`,
    }));
    setViewerState({
      visible: true,
      images: viewerImages,
      index,
    });
  };

  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    []
  );

  const showToast = (message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4200);
  };

  const query = useQuery({
    queryKey: qk.assignments,
    queryFn: () => fetchAssignments(),
  });

  // آمار شخصی از همان تابع بک‌اندی می‌آید که لیدر بورد و پروفایل استفاده می‌کنند؛
  // دیگر هیچ درصدی روی کلاینت حساب نمی‌شود.
  const statsQuery = useQuery({
    queryKey: qk.userStats(user?.id ?? 0),
    queryFn: () => fetchUserStats(user?.id ?? 0),
    enabled: Boolean(user?.id),
  });
  const meStats: LeaderboardEntry | undefined = statsQuery.data;

  // شمارندهٔ کارت «مهلت گذشته» از همان منبعی می‌آید که صفحهٔ اختصاصی.
  const overdueQuery = useQuery({
    queryKey: qk.overdue,
    queryFn: fetchOverdueAssignments,
  });
  const overdueCount = overdueQuery.data?.length ?? 0;

  useFocusEffect(
    useCallback(() => {
      void queryClient.invalidateQueries({ queryKey: qk.assignments });
      void queryClient.invalidateQueries({ queryKey: qk.overdue });
    }, [queryClient])
  );

  const toggle = useMutation({
    mutationFn: (id: number) => toggleAssignment(id),
    onMutate: async (id: number) => {
      await queryClient.cancelQueries({ queryKey: qk.assignments });
      const previous = queryClient.getQueryData<Assignment[]>(qk.assignments);
      queryClient.setQueryData<Assignment[]>(qk.assignments, (old) =>
        (old ?? []).map((item) => {
          if (item.id !== id) return item;
          const nextDone = !item.is_completed_by_me;
          return {
            ...item,
            is_completed_by_me: nextDone,
            completed: nextDone,
            completed_by_users: nextDone
              ? [
                  ...item.completed_by_users.filter((person) => person.id !== user?.id),
                  { id: user?.id ?? 0, username: user?.username ?? null },
                ]
              : item.completed_by_users.filter((person) => person.id !== user?.id),
          };
        })
      );
      return { previous };
    },
    onError: (error, _id, context) => {
      if (context?.previous) queryClient.setQueryData(qk.assignments, context.previous);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => undefined);
      showToast(
        error instanceof ApiError && error.message
          ? error.message
          : "تغییر وضعیت انجام نشد. دوباره تلاش کنید."
      );
    },
    onSuccess: (updated) => {
      queryClient.setQueryData<Assignment[]>(qk.assignments, (old) =>
        (old ?? []).map((item) => (item.id === updated.id ? updated : item))
      );
      if (updated.is_completed_by_me) {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
      } else {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
      }
      void queryClient.invalidateQueries({ queryKey: qk.overview });
      void queryClient.invalidateQueries({ queryKey: qk.leaderboard });
      void queryClient.invalidateQueries({ queryKey: qk.userStats(user?.id ?? 0) });
      void queryClient.invalidateQueries({ queryKey: qk.assignment(updated.id) });
      void queryClient.invalidateQueries({ queryKey: qk.assignmentTeam(updated.id) });
      void queryClient.invalidateQueries({ queryKey: qk.assignments });
      void queryClient.invalidateQueries({ queryKey: qk.overdue });
    },
  });

  const remove = useMutation({
    mutationFn: (id: number) => deleteAssignment(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.assignments });
      void queryClient.invalidateQueries({ queryKey: qk.overdue });
      void queryClient.invalidateQueries({ queryKey: qk.overview });
      void queryClient.invalidateQueries({ queryKey: qk.leaderboard });
      void queryClient.invalidateQueries({ queryKey: qk.userStats(user?.id ?? 0) });
    },
    onError: (error) => {
      showToast(error instanceof ApiError && error.message ? error.message : "حذف تکلیف انجام نشد.");
    },
  });

  const all = query.data ?? [];
  const completedCount = all.filter((item) => item.is_completed_by_me).length;

  const isOverdueItem = (item: Assignment): boolean => {
    if (!item.due_date) return false;
    const due = parseDue(item.due_date);
    if (!due) return false;
    if (due.getTime() <= now) return true;
    const cd = dueCountdown(item.due_date, now, bells, item.subject_id);
    if (cd && cd.overdue) return true;
    const dueDate = new Date(due.getTime());
    const nowDate = new Date(now);
    const dueDayNum = dueDate.getFullYear() * 10000 + (dueDate.getMonth() + 1) * 100 + dueDate.getDate();
    const nowDayNum = nowDate.getFullYear() * 10000 + (nowDate.getMonth() + 1) * 100 + nowDate.getDate();
    if (dueDayNum < nowDayNum) return true;
    if (dueDayNum === nowDayNum && nowDate.getHours() >= 14) return true;
    return false;
  };

  const filtered = useMemo(() => {
    // صفحه تکالیف جاری فقط و فقط شامل تکالیف فعال و دارای مهلت است.
    // تمام تکالیف مهلت‌گذشته منحصراً در صفحه اختصاصی /overdue نمایش داده می‌شوند.
    let list = all.filter((item) => !isOverdueItem(item));
    if (filter === "active") list = list.filter((item) => !item.is_completed_by_me);
    if (filter === "done") list = list.filter((item) => item.is_completed_by_me);
    if (category === "project") list = list.filter((item) => item.subtype === "practical");
    else if (category) list = list.filter((item) => item.category === category);
    if (subject) list = list.filter((item) => item.subject_id === subject);
    return list;
  }, [all, category, filter, subject, now, bells]);

  const displayed = useMemo(() => {
    const list = [...filtered];
    if (sort === "deadline") {
      const keyed = list.map((item) => ({
        item,
        key: alignedDeadline(item, now, bells),
      }));
      keyed.sort(
        (a, b) =>
          a.key - b.key ||
          (parseDue(b.item.created_at)?.getTime() ?? 0) -
            (parseDue(a.item.created_at)?.getTime() ?? 0)
      );
      return keyed.map((entry) => entry.item);
    }
    const direction = sort === "oldest" ? 1 : -1;
    list.sort(
      (a, b) =>
        direction *
        ((parseDue(a.created_at)?.getTime() ?? 0) - (parseDue(b.created_at)?.getTime() ?? 0))
    );
    return list;
  }, [filtered, sort, now, bells]);

  const pending = all.filter((item) => !item.is_completed_by_me && !isOverdueItem(item));

  const groups = useMemo(() => {
    const urgent: Assignment[] = [];
    const later: Assignment[] = [];
    const completed: Assignment[] = [];
    for (const item of displayed) {
      if (isOverdueItem(item)) continue;
      if (item.is_completed_by_me) {
        completed.push(item);
        continue;
      }
      if (!item.due_date) {
        later.push(item);
        continue;
      }
      const countdown = dueCountdown(item.due_date, now, bells, item.subject_id);
      if (!countdown) {
        later.push(item);
      } else if (countdown.urgent && !countdown.overdue) {
        urgent.push(item);
      } else {
        later.push(item);
      }
    }
    return [
      { key: "urgent", title: "فوری (کمتر از ۴۸ ساعت)", tone: "red" as Tone, items: urgent },
      { key: "upcoming", title: "پیشِ رو", tone: "yellow" as Tone, items: later },
      { key: "done", title: "انجام‌شده", tone: "none" as Tone, items: completed },
    ].filter((group) => group.items.length > 0);
  }, [displayed, now, bells]);

  const upcoming = useMemo(
    () =>
      [...pending]
        .filter((item) => !isOverdueItem(item))
        .sort((a, b) => alignedDeadline(a, now, bells) - alignedDeadline(b, now, bells))
        .slice(0, 5),
    [pending, now, bells]
  );

  const create = () => {
    if (!staff) return;
    router.push("/new-assignment");
  };

  const confirmDelete = (assignment: Assignment) => {
    Alert.alert(
      "حذف تکلیف",
      `«${assignment.title}» حذف شود؟ این کار قابل بازگشت نیست.`,
      [
        { text: "انصراف", style: "cancel" },
        {
          text: "حذف",
          style: "destructive",
          onPress: () => remove.mutate(assignment.id),
        },
      ]
    );
  };

  const refreshing = query.isRefetching;

  return (
    <Screen edges={["top"]} underStatusBar>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: insets.top + spacing.xs,
            paddingBottom: tabBarReserve + insets.bottom + 28,
          },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void query.refetch()}
            progressViewOffset={insets.top}
            tintColor={colors.amber}
            colors={[colors.amber]}
            progressBackgroundColor={colors.panel}
          />
        }
      >
        {/* header */}
        <Animated.View entering={FadeInDown.duration(180)} style={{ marginBottom: 16 }}>
          <Kicker text="assignments" dot style={{ marginBottom: 10 }} />
          <View style={styles.headerRow}>
            <View style={{ flexShrink: 1, minWidth: 0 }}>
              <AppText style={{ fontFamily: fonts.black, fontSize: 24, lineHeight: 33, letterSpacing: -0.4 }}>
                تکالیف و پروژه‌ها
              </AppText>
              <AppText color={colors.faint} style={{ fontSize: 13, lineHeight: 22, marginTop: 4 }}>
                مدیریت، زمان‌بندی و پیگیری تکالیف درسی
              </AppText>
            </View>

            {staff ? (
              <Pressable
                onPress={create}
                style={({ pressed }) => [styles.addButton, pressed && { opacity: 0.9 }]}
                accessibilityRole="button"
                accessibilityLabel="افزودن تکالیف"
              >
                <View style={styles.addBadge}>
                  <Ionicons name="add" size={15} color={colors.white} />
                </View>
                <AppText
                  color={colors.black}
                  style={{ fontFamily: fonts.black, fontSize: 13, lineHeight: 19 }}
                >
                  افزودن تکالیف
                </AppText>
              </Pressable>
            ) : null}
          </View>
        </Animated.View>

        <Animated.View entering={FadeInDown.duration(180).delay(20)} style={{ marginBottom: 16 }}>
          <SchoolStatusStrip />
        </Animated.View>

        <Animated.View entering={FadeInDown.duration(180).delay(40)}>
          <WorkloadPanel items={all} now={now} />
          <SubjectsPanel items={all} />
          <ActivityPanel
            completed={meStats?.completed_count ?? completedCount}
            total={meStats?.total_assignments ?? all.length}
            percentage={meStats?.completion_percentage}
            onPress={() => setFilter("all")}
          />
          <TypesPanel items={all} />
          <DeadlinesPanel
            items={upcoming}
            now={now}
            bells={bells}
            onOpen={(id) => router.push({ pathname: "/assignment/[id]", params: { id: String(id) } })}
          />
        </Animated.View>

        {/* toolbar */}
        <Panel corners contentStyle={styles.toolbar} style={{ marginBottom: 20 }}>
          <View style={styles.filterRow}>
            <View style={styles.filterGroup}>
              {STATUS_FILTERS.map((option) => {
                const active = filter === option.key;
                return (
                  <Pressable
                    key={option.key}
                    onPress={() => {
                      if (active) return;
                      void Haptics.selectionAsync().catch(() => undefined);
                      setFilter(option.key);
                    }}
                    style={[styles.filterButton, active && styles.filterButtonActive]}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: active }}
                  >
                    <AppText
                      color={active ? colors.black : colors.faint}
                      style={{ fontFamily: fonts.semibold, fontSize: 12, lineHeight: 18 }}
                    >
                      {option.label}
                    </AppText>
                  </Pressable>
                );
              })}
            </View>

            <View style={{ flex: 1 }} />

            <View style={styles.badge}>
              <PulseDot size={5} tone={colors.white} glow={false} />
              <AppText color={colors.textSoft} style={{ fontSize: 10, lineHeight: 14 }}>
                {fmtNum(displayed.length)} ITEMS
              </AppText>
            </View>
          </View>

          <View style={styles.dropdownGrid}>
            <Pressable
              onPress={() => setSheet("category")}
              style={styles.dropdown}
              accessibilityRole="button"
              accessibilityLabel="فیلتر دسته‌بندی"
            >
              <Ionicons name="funnel-outline" size={15} color={colors.textSoft} />
              <AppText numberOfLines={1} color={colors.textSoft} style={{ fontSize: 12, flex: 1, textAlign: "right" }}>
                {CATEGORY_OPTIONS.find((option) => option.value === category)?.label ?? "همه دسته‌ها"}
              </AppText>
              <Ionicons name="chevron-down" size={13} color={colors.faint} />
            </Pressable>

            <Pressable
              onPress={() => setSheet("subject")}
              style={styles.dropdown}
              accessibilityRole="button"
              accessibilityLabel="فیلتر درس"
            >
              <Ionicons name="book-outline" size={15} color={colors.textSoft} />
              <AppText numberOfLines={1} color={colors.textSoft} style={{ fontSize: 12, flex: 1, textAlign: "right" }}>
                {SUBJECT_OPTIONS.find((option) => option.value === subject)?.label ?? "همه درس‌ها"}
              </AppText>
              <Ionicons name="chevron-down" size={13} color={colors.faint} />
            </Pressable>

            <Pressable
              onPress={() => setSheet("sort")}
              style={styles.dropdown}
              accessibilityRole="button"
              accessibilityLabel="ترتیب نمایش"
            >
              <Ionicons name="swap-vertical" size={15} color={colors.textSoft} />
              <AppText numberOfLines={1} color={colors.textSoft} style={{ fontSize: 12, flex: 1, textAlign: "right" }}>
                {SORT_OPTIONS.find((option) => option.value === sort)?.label ?? "جدیدترین"}
              </AppText>
              <Ionicons name="chevron-down" size={13} color={colors.faint} />
            </Pressable>

            <View style={styles.viewGroup}>
              {(
                [
                  { key: "grid" as ViewMode, icon: "grid-outline" as const, label: "نمایش شبکه‌ای" },
                  { key: "list" as ViewMode, icon: "list-outline" as const, label: "نمایش لیستی" },
                ]
              ).map((option) => {
                const active = view === option.key;
                return (
                  <Pressable
                    key={option.key}
                    onPress={() => {
                      void Haptics.selectionAsync().catch(() => undefined);
                      setView(option.key);
                    }}
                    style={[styles.viewButton, active && styles.viewButtonActive]}
                    accessibilityRole="button"
                    accessibilityLabel={option.label}
                    accessibilityState={{ selected: active }}
                  >
                    <Ionicons
                      name={option.icon}
                      size={16}
                      color={active ? colors.black : colors.faint}
                    />
                  </Pressable>
                );
              })}
            </View>
          </View>
        </Panel>

        {/* list */}
        {(query.isLoading || query.isPending) && all.length === 0 ? (
          <View style={{ gap: 12 }}>
            {[0, 1, 2, 3].map((index) => (
              <AssignmentCardSkeleton key={index} />
            ))}
          </View>
        ) : query.isError && all.length === 0 ? (
          <Panel corners contentStyle={styles.emptyBox}>
            <View style={styles.emptyIconDanger}>
              <Ionicons name="refresh" size={20} color={colors.danger} />
            </View>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }}>
              بارگذاری داده‌ها ناموفق بود
            </AppText>
            <AppText align="center" color={colors.faint} style={{ fontSize: 12 }}>
              اتصال اینترنت را بررسی کنید.
            </AppText>
            <Pressable
              onPress={() => void query.refetch()}
              style={[styles.primaryButton, { marginTop: 4 }]}
              accessibilityRole="button"
            >
              <Ionicons name="refresh" size={14} color={colors.black} />
              <AppText color={colors.black} style={{ fontFamily: fonts.bold, fontSize: 12 }}>
                تلاش دوباره
              </AppText>
            </Pressable>
          </Panel>
        ) : (
          <View style={{ gap: 28 }}>
            {displayed.length === 0 ? (
              <Panel corners contentStyle={styles.emptyBox}>
                <Ionicons name="clipboard-outline" size={30} color={colors.faint} />
                <AppText align="center" color={colors.faint} style={{ fontSize: 14, lineHeight: 22 }}>
                  {all.length === 0 ? "هنوز تکلیفی ثبت نشده" : "تکلیفی با این فیلترها پیدا نشد"}
                </AppText>
                {all.length === 0 && staff ? (
                  <Pressable
                    onPress={create}
                    style={[styles.ghostButton, { marginTop: 4 }]}
                    accessibilityRole="button"
                  >
                    <Ionicons name="add" size={14} color={colors.textSoft} />
                    <AppText color={colors.textSoft} style={{ fontFamily: fonts.bold, fontSize: 12 }}>
                      افزودن اولین تکلیف
                    </AppText>
                  </Pressable>
                ) : null}
              </Panel>
            ) : (
              groups.map((group) => (
                <View key={group.key}>
                  <View style={styles.groupHead}>
                    <View style={[styles.groupDot, { backgroundColor: TONE_DOT[group.tone] }]} />
                    <AppText style={{ fontFamily: fonts.black, fontSize: 14, lineHeight: 20 }}>
                      {group.title}
                    </AppText>
                    <View style={styles.groupCount}>
                      <AppText ltr color={colors.faint} style={{ fontSize: 10, lineHeight: 14 }}>
                        {fmtNum(group.items.length)}
                      </AppText>
                    </View>
                    <View style={styles.groupRule} />
                  </View>

                  <View style={{ gap: 12 }}>
                    {group.items.map((item, index) => (
                      <Animated.View key={item.id} entering={FadeInDown.duration(180).delay(Math.min(index * 20, 120))}>
                        <AssignmentCard
                          assignment={item}
                          view={view}
                          now={now}
                          bells={bells}
                          canManage={staff}
                          busy={toggle.isPending && toggle.variables === item.id}
                          onOpenImage={handleOpenImage}
                          onOpen={() =>
                            router.push({
                              pathname: "/assignment/[id]",
                              params: { id: String(item.id) },
                            })
                          }
                          onToggle={() => toggle.mutate(item.id)}
                          onEdit={() =>
                            router.push({
                              pathname: "/new-assignment",
                              params: { id: String(item.id) },
                            })
                          }
                          onDelete={() => confirmDelete(item)}
                        />
                      </Animated.View>
                    ))}
                  </View>
                </View>
              ))
            )}

            {/* تکالیف مهلت گذشته: کارت مستقل به‌جای فهرست درون‌صفحه‌ای — همیشه قابل دسترس حتی وقتی تکلیف جاری صفر است */}
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync().catch(() => undefined);
                router.push("/overdue");
              }}
              style={styles.overdueCard}
              accessibilityRole="button"
              accessibilityLabel={`تکالیف مهلت گذشته، ${fmtNum(overdueCount)} مورد`}
            >
              <Corners />
              <View style={styles.overdueIcon}>
                <Ionicons name="alarm-outline" size={20} color={colors.danger} />
              </View>
              <View style={{ flex: 1, gap: 3 }}>
                <View style={styles.overdueTitleRow}>
                  <AppText style={{ fontFamily: fonts.black, fontSize: 13, lineHeight: 19 }}>
                    تکالیف مهلت گذشته
                  </AppText>
                  <View style={styles.overdueBadge}>
                    <AppText
                      ltr
                      color={colors.danger}
                      style={{ fontSize: 10, lineHeight: 14, fontVariant: ["tabular-nums"] }}
                    >
                      {fmtNum(overdueCount)}
                    </AppText>
                  </View>
                </View>
                <AppText color={colors.faint} style={{ fontSize: 10.5, lineHeight: 16 }}>
                  {overdueCount > 0
                    ? "همهٔ تکالیفی که مهلتشان گذشته — انجام‌شده و انجام‌نشده"
                    : "هیچ تکلیفی از مهلت نگذشته"}
                </AppText>
              </View>
              <Ionicons name="chevron-back" size={16} color={colors.faint} />
            </Pressable>
          </View>
        )}
      </ScrollView>

      {toast ? (
        <Animated.View
          key={toast}
          entering={FadeIn.duration(180)}
          style={[styles.toast, { bottom: tabBarReserve + insets.bottom + 12 }]}
          pointerEvents="none"
        >
          <AppText align="center" color="#fee2e2" style={{ fontFamily: fonts.semibold, fontSize: 12, lineHeight: 22 }}>
            {toast}
          </AppText>
        </Animated.View>
      ) : null}

      <SelectSheet
        visible={sheet === "category"}
        title="دسته‌بندی"
        options={CATEGORY_OPTIONS}
        value={category}
        onSelect={setCategory}
        onClose={() => setSheet(null)}
      />
      <SelectSheet
        visible={sheet === "subject"}
        title="درس"
        options={SUBJECT_OPTIONS}
        value={subject}
        onSelect={setSubject}
        onClose={() => setSheet(null)}
      />
      <SelectSheet
        visible={sheet === "sort"}
        title="ترتیب نمایش"
        options={SORT_OPTIONS}
        value={sort}
        onSelect={(value) => setSort(value as Sort)}
        onClose={() => setSheet(null)}
      />

      <ImageViewer
        visible={viewerState.visible}
        images={viewerState.images}
        index={viewerState.index}
        onClose={() => setViewerState((prev) => ({ ...prev, visible: false }))}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: screenGutter,
    paddingTop: spacing.xs,
  },

  /* header */
  headerRow: {
    flexDirection: "row-reverse",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
    flexWrap: "wrap",
  },
  addButton: {
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 10,
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.70)",
    backgroundColor: colors.white,
  },
  addBadge: {
    width: 24,
    height: 24,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.black,
  },

  /* panels */
  panelPad: { padding: 16 },
  panelHead: {
    flexDirection: "row-reverse",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 14,
  },
  badge: {
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 5,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.white10,
    backgroundColor: colors.white04,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  chartEmpty: { height: 132, alignItems: "center", justifyContent: "center" },
  axisRow: {
    flexDirection: "row-reverse",
    justifyContent: "space-between",
    paddingTop: 4,
  },
  subjectsRow: {
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 14,
  },
  donutCenter: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  legendRow: {
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 8,
  },
  legendDot: { width: 9, height: 9, borderRadius: 5 },

  donutCallout: {
    position: "absolute",
    width: CALLOUT_WIDTH,
    height: CALLOUT_HEIGHT,
    justifyContent: "center",
    gap: 5,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.white18,
    backgroundColor: "rgba(9,9,14,0.97)",
    paddingHorizontal: 9,
    paddingVertical: 8,
    zIndex: 3,
  },
  donutCalloutHead: {
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 6,
  },
  donutCalloutStats: {
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 5,
  },

  subjectSheetTrack: {
    height: 8,
    borderRadius: 4,
    backgroundColor: "rgba(255,255,255,0.08)",
    overflow: "hidden",
  },
  subjectSheetFill: { height: "100%", borderRadius: 4 },

  activityTop: {
    flexDirection: "row-reverse",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 10,
  },
  activityTrack: {
    height: 14,
    borderRadius: radius.pill,
    backgroundColor: "rgba(255,255,255,0.08)",
    overflow: "hidden",
    flexDirection: "row-reverse",
  },
  activityFill: {
    height: "100%",
    borderRadius: radius.pill,
    backgroundColor: colors.success,
  },
  activityLegend: {
    flexDirection: "row-reverse",
    gap: 8,
    marginTop: 14,
  },

  deadlineRow: {
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 10,
    borderRadius: 16,
    borderWidth: 1,
    backgroundColor: "rgba(255,255,255,0.02)",
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  deadlineDot: { width: 8, height: 8, borderRadius: 4 },

  /* toolbar */
  toolbar: { padding: 12, gap: 12 },
  filterRow: {
    flexDirection: "row-reverse",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  filterGroup: {
    flexDirection: "row-reverse",
    gap: 6,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.white10,
    backgroundColor: "rgba(255,255,255,0.02)",
    padding: 4,
  },
  filterButton: {
    minHeight: 40,
    paddingHorizontal: 14,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  filterButtonActive: { backgroundColor: colors.white },
  dropdownGrid: {
    flexDirection: "row-reverse",
    flexWrap: "wrap",
    gap: 8,
  },
  dropdown: {
    flexBasis: "47%",
    flexGrow: 1,
    minHeight: 44,
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.white10,
    backgroundColor: "rgba(255,255,255,0.02)",
    paddingHorizontal: 10,
  },
  viewGroup: {
    flexDirection: "row-reverse",
    gap: 4,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.white10,
    backgroundColor: "rgba(255,255,255,0.02)",
    padding: 4,
  },
  viewButton: {
    width: 40,
    height: 36,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  viewButtonActive: { backgroundColor: colors.white },

  /* cards */
  listCard: {
    position: "relative",
    borderRadius: 16,
    borderWidth: 1,
    backgroundColor: "rgba(9,9,14,0.92)",
    paddingRight: 16,
    paddingLeft: 12,
    paddingVertical: 14,
    gap: 12,
    overflow: "hidden",
  },
  listEdge: {
    position: "absolute",
    top: 12,
    bottom: 12,
    right: 0,
    width: 4,
    borderTopLeftRadius: 4,
    borderBottomLeftRadius: 4,
  },
  listTop: {
    flexDirection: "row-reverse",
    alignItems: "flex-start",
    gap: 12,
  },
  metaWrap: {
    flexDirection: "row-reverse",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 12,
    rowGap: 4,
    marginTop: 4,
  },
  metaLine: {
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    flexShrink: 1,
  },
  creatorBadge: {
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 5,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.white10,
    backgroundColor: colors.white03,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  listFooter: {
    flexDirection: "row-reverse",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  countdownWrap: { flexDirection: "row-reverse", alignItems: "center" },
  chip: {
    maxWidth: 210,
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 5,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  toggle: {
    minHeight: 40,
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 6,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  toggleOpen: {
    borderColor: colors.white12,
    backgroundColor: colors.white03,
  },
  toggleDone: {
    borderColor: "rgba(52,211,153,0.30)",
    backgroundColor: "rgba(52,211,153,0.10)",
  },
  cardIconButton: {
    width: 40,
    height: 40,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.white10,
    backgroundColor: colors.white03,
  },
  stack: {
    flexDirection: "row-reverse",
    alignItems: "center",
  },
  stackAvatar: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderColor: colors.ink,
  },

  gridCard: {
    position: "relative",
    borderRadius: 24,
    borderWidth: 1,
    backgroundColor: "rgba(9,9,14,0.92)",
    padding: 16,
    paddingRight: 20,
    overflow: "hidden",
  },
  gridEdge: {
    position: "absolute",
    top: 16,
    bottom: 16,
    right: 0,
    width: 4,
    borderTopLeftRadius: 4,
    borderBottomLeftRadius: 4,
  },
  gridHead: {
    flexDirection: "row-reverse",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 8,
  },
  gridFooter: {
    flexDirection: "row-reverse",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.08)",
    paddingTop: 12,
    marginTop: 12,
  },

  /* groups */
  groupHead: {
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 4,
    marginBottom: 12,
  },
  groupDot: { width: 10, height: 10, borderRadius: 5 },
  groupCount: {
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.white10,
    backgroundColor: colors.white03,
    paddingHorizontal: 8,
    paddingVertical: 1,
  },
  groupRule: { flex: 1, height: 1, backgroundColor: "rgba(255,255,255,0.10)" },

  /* overdue card */
  overdueCard: {
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 12,
    overflow: "hidden",
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: "rgba(239,68,68,0.28)",
    backgroundColor: "rgba(239,68,68,0.08)",
    padding: 16,
  },
  overdueIcon: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "rgba(239,68,68,0.32)",
    backgroundColor: "rgba(239,68,68,0.14)",
  },
  overdueTitleRow: {
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 8,
  },
  overdueBadge: {
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: "rgba(239,68,68,0.35)",
    backgroundColor: "rgba(239,68,68,0.14)",
    paddingHorizontal: 7,
    paddingVertical: 1,
  },

  /* empty / error */
  emptyBox: {
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 20,
    paddingVertical: 40,
  },
  emptyIconDanger: {
    width: 48,
    height: 48,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "rgba(248,113,113,0.30)",
    backgroundColor: "rgba(248,113,113,0.10)",
  },
  primaryButton: {
    minHeight: 44,
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 18,
    borderRadius: 12,
    backgroundColor: colors.white,
  },
  ghostButton: {
    minHeight: 44,
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 16,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.white12,
    backgroundColor: colors.white03,
  },

  skeleton: {
    height: 120,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.06)",
    backgroundColor: "rgba(255,255,255,0.02)",
  },

  toast: {
    position: "absolute",
    left: 16,
    right: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(248,113,113,0.40)",
    backgroundColor: "rgba(26,11,13,0.96)",
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
});
