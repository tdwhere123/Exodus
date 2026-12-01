import Constants from "expo-constants";

const appVariant = Constants.expoConfig?.extra?.appVariant;

export const EXODUS_BRAND_MARK_SOURCE =
  appVariant === "development"
    ? require("../../../../assets/dev/exodus-dev-ios-1024.png")
    : require("../../../../assets/prod/exodus-prod-ios-1024.png");
