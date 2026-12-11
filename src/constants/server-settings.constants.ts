import { AppConstants } from "@/server.constants";
import {
  CredentialSettingsDto,
  FilamentSettingsDto,
  FrontendSettingsDto,
  ServerSettingsDto,
  TimeoutSettingsDto,
  WizardSettingsDto,
} from "@/services/interfaces/settings.dto";
import { v4 as uuidv4 } from "uuid";

export const wizardSettingKey = "wizard";
export const getDefaultWizardSettings = (): WizardSettingsDto => ({
  wizardCompleted: false,
  wizardCompletedAt: null,
  wizardVersion: 0,
});

export const serverSettingsKey = "server";
export const getDefaultServerSettings = (): ServerSettingsDto => ({
  sentryDiagnosticsEnabled: false,
  loginRequired: true,
  registration: false,
  experimentalMoonrakerSupport: false,
  experimentalBambuSupport: false,
  experimentalPrusaLinkSupport: false,
});

export const credentialSettingsKey = "credentials";
export const getDefaultCredentialSettings = (): CredentialSettingsDto => ({
  // Signing only, verification is automatic
  jwtExpiresIn: AppConstants.DEFAULT_JWT_EXPIRES_IN,
  // Verification only, bringing into effect requires updating all stored refresh tokens
  refreshTokenAttempts: AppConstants.DEFAULT_REFRESH_TOKEN_ATTEMPTS,
  // Verification only, bringing into effect requires updating all stored refresh tokens
  refreshTokenExpiry: AppConstants.DEFAULT_REFRESH_TOKEN_EXPIRY,
  // API key for slicer integration (PrusaSlicer, etc.)
  slicerApiKey: null,
});

export const frontendSettingKey = "frontend";
export const getDefaultFrontendSettings = (): FrontendSettingsDto => ({
  gridCols: 4,
  gridRows: 2,
  largeTiles: false,
  tilePreferCancelOverQuickStop: false,
  gridNameSortDirection: "horizontal",
});

export const timeoutSettingKey = "timeout";
export const getDefaultTimeout = (): TimeoutSettingsDto => ({
  apiTimeout: 10000,
  apiUploadTimeout: 30000,
});

export const filamentSettingKey = "filament";
export const getDefaultFilamentSettings = (): FilamentSettingsDto => ({
  // When to show the filament dialog before a queued job is printed: "always", "warnings" (only when something
  // does not match) or "never". A tool mapping that cannot be chosen automatically always shows the dialog.
  reviewMode: "always",
  // Largest "redmean" distance between two colors that still counts as the same filament color
  colorTolerance: 150,
  // Warn when a spool keeps less than the grams needed plus this margin
  extraGrams: 0,
  // Warn when the material of the loaded filament differs from the one the file was sliced for
  checkMaterial: true,
  // Do not allow printing while the filament check has warnings
  blockOnWarnings: false,
});

export const getDefaultSettings = () => ({
  [serverSettingsKey]: getDefaultServerSettings(),
  [wizardSettingKey]: getDefaultWizardSettings(),
  [credentialSettingsKey]: {
    ...getDefaultCredentialSettings(),
    jwtSecret: uuidv4(),
  },
  [frontendSettingKey]: getDefaultFrontendSettings(),
  [timeoutSettingKey]: getDefaultTimeout(),
  [filamentSettingKey]: getDefaultFilamentSettings(),
});
