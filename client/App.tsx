import React, { useEffect, useState } from "react";
import {
  Appearance,
  StyleSheet,
  View,
  ActivityIndicator,
  Button,
  Text,
  Image,
} from "react-native";
import { NavigationContainer } from "@react-navigation/native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import Toast from "react-native-toast-message";

import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/query-client";

import RootStackNavigator from "@/navigation/RootStackNavigator";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { UpdateReadyBanner } from "@/components/UpdateReadyBanner";
import { useTranslations } from "@/lib/translations";
import { useChatStore } from "@/lib/store";
import { useTheme } from "@/hooks/useTheme";
import { Spacing } from "@/constants/theme";
import { registerBackgroundUpdateCheck } from "@/lib/update-checker";

function AppContent() {
  const loadFromStorage = useChatStore((state) => state.loadFromStorage);
  const themeSetting = useChatStore((state) => state.settings.theme);
  const { theme } = useTheme();
  const t = useTranslations();
  const [hydration, setHydration] = useState<"loading" | "ready" | "failed">(
    "loading",
  );

  useEffect(() => {
    if (hydration === "loading") {
      loadFromStorage().then((result) =>
        setHydration(result === false ? "failed" : "ready"),
      );
    }
  }, [loadFromStorage, hydration]);

  useEffect(() => {
    registerBackgroundUpdateCheck();
  }, []);

  useEffect(() => {
    Appearance.setColorScheme(
      themeSetting === "system" ? "unspecified" : themeSetting,
    );
  }, [themeSetting]);

  const statusBarStyle =
    themeSetting === "system"
      ? "auto"
      : themeSetting === "dark"
        ? "light"
        : "dark";

  if (hydration !== "ready") {
    return (
      <View
        style={[
          styles.splashContainer,
          { backgroundColor: theme.backgroundRoot },
        ]}
      >
        <Image
          source={require("../assets/images/icon.png")}
          style={styles.splashIcon}
        />
        {hydration === "failed" ? (
          <>
            <Text style={{ color: theme.text }}>{t.historyReadFailed}</Text>
            <Button title={t.retry} onPress={() => setHydration("loading")} />
          </>
        ) : (
          <ActivityIndicator
            size="large"
            color={theme.primary}
            style={styles.splashSpinner}
          />
        )}
      </View>
    );
  }

  return (
    <>
      <NavigationContainer>
        <RootStackNavigator />
      </NavigationContainer>
      <UpdateReadyBanner />
      <Toast />
      <StatusBar style={statusBarStyle} />
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <SafeAreaProvider>
          <GestureHandlerRootView style={styles.root}>
            <KeyboardProvider>
              <AppContent />
            </KeyboardProvider>
          </GestureHandlerRootView>
        </SafeAreaProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  splashContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  splashIcon: {
    width: 120,
    height: 120,
  },
  splashSpinner: {
    marginTop: Spacing["2xl"],
  },
});
