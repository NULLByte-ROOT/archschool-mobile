import { BlurView } from "expo-blur";
import { LinearGradient } from "expo-linear-gradient";
import type { ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";
import {
  SafeAreaView,
  useSafeAreaInsets,
  type Edge,
} from "react-native-safe-area-context";

import { BlueprintGrid } from "@/components/BlueprintGrid";
import { colors, gradients } from "@/theme/tokens";

export function Screen({
  children,
  edges = ["top"],
  grid = true,
  underStatusBar = false,
  statusVeil = true,
}: {
  children: ReactNode;
  edges?: Edge[];
  grid?: boolean;
  /**
   * Let the app paint (and scroll) underneath the status bar the way iOS does:
   * the top inset is removed here and the screen itself adds it back as content
   * padding, while a frosted veil keeps the clock/battery readable.
   */
  underStatusBar?: boolean;
  /** Draw the frosted strip behind the clock (default on for `underStatusBar`). */
  statusVeil?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const safeEdges = underStatusBar
    ? edges.filter((edge) => edge !== "top")
    : edges;

  return (
    <View style={styles.root}>
      <LinearGradient
        colors={gradients.screen}
        start={{ x: 0.1, y: 0 }}
        end={{ x: 0.9, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      {/* Static ambient backdrop washes so Liquid Glass surfaces refract depth */}
      <LinearGradient
        pointerEvents="none"
        colors={["rgba(56,189,248,0.08)", "rgba(99,102,241,0.03)", "rgba(0,0,0,0)"]}
        start={{ x: 0.85, y: 0 }}
        end={{ x: 0.15, y: 0.55 }}
        style={styles.topGlow}
      />
      <LinearGradient
        pointerEvents="none"
        colors={["rgba(0,0,0,0)", "rgba(139,92,246,0.04)", "rgba(56,189,248,0.05)"]}
        start={{ x: 0.7, y: 0.45 }}
        end={{ x: 0.1, y: 1 }}
        style={styles.bottomGlow}
      />
      {grid ? <BlueprintGrid /> : null}
      <SafeAreaView edges={safeEdges} style={styles.safe}>
        {children}
      </SafeAreaView>
      {underStatusBar && statusVeil && insets.top > 0 ? (
        <View
          pointerEvents="none"
          style={[styles.veil, { height: insets.top }]}
        >
          {/* Same trade-off as the tab bar: real glass on iOS, a static veil on
              Android so switching tabs never pays for a full-screen blur. */}
          {Platform.OS === "ios" ? (
            <BlurView
              intensity={60}
              tint="systemChromeMaterialDark"
              blurMethod="dimezisBlurViewSdk31Plus"
              style={StyleSheet.absoluteFill}
            />
          ) : null}
          <LinearGradient
            colors={["rgba(8,8,11,0.82)", "rgba(8,8,11,0.34)"]}
            style={StyleSheet.absoluteFill}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.ink },
  safe: { flex: 1 },
  topGlow: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: 380,
  },
  bottomGlow: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    height: 360,
  },
  veil: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 30,
    overflow: "hidden",
  },
});
