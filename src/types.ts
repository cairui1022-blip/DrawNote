export type PurposeKind =
  | 'social-card'
  | 'infographic'
  | 'comic'
  | 'ip-character'
  | 'ecommerce'
  | 'pure-image';

export type WorkbenchMode = 'image' | 'prompt';

export type PromptFormat = 'cn_natural' | 'en_mj' | 'safe_style';

export type StyleSourceRepo = 'handraw-style' | 'gemskills' | 'custom';

export type ConcreteStyleCategory =
  | 'fa-editorial'
  | 'fb-storybook'
  | 'fc-graphic'
  | 'fd-japanese'
  | 'fe-guofeng'
  | 'ff-tactile3d'
  | 'fg-anime'
  | 'fh-experimental'
  | 'fi-photography'
  | 'gs-traditional'
  | 'gs-digital'
  | 'gs-cultural'
  | 'gs-illustration'
  | 'gs-photography'
  | 'gs-design'
  | 'gs-retro'
  | 'gs-technique'
  | 'gs-decorative'
  | 'gs-creative';

export type StyleCategory = 'all' | 'featured' | ConcreteStyleCategory;

export type ColorGroup = 'blue' | 'green' | 'red-pink' | 'yellow-orange' | 'purple' | 'neutral';

export type LayoutSchematicKind =
  | 'top-text'
  | 'bottom-text'
  | 'split-vertical'
  | 'bubble-ip'
  | 'quote-card'
  | 'three-tier'
  | 'split-list'
  | 'center-icons'
  | 'center-grid'
  | 'list-card'
  | 'pyramid'
  | 'annotated-center'
  | 'alternating-rows'
  | 'two-col-compare'
  | 'four-panel'
  | 'two-panel-vs'
  | 'three-panel'
  | 'six-panel'
  | 'character-sheet'
  | 'turnaround'
  | 'sticker-grid'
  | 'hero-product'
  | 'feature-compare'
  | 'detail-zoom';

export interface PurposeOption {
  id: PurposeKind;
  label: string;
  shortDesc: string;
  recommendedRatio: string;
  usesLayout: boolean;
  sceneRuleCn: string;
  sceneRuleEn: string;
  styleGuidanceCn: string;
}

export interface LayoutItem {
  id: string;
  title: string;
  kinds: PurposeKind[];
  description: string;
  promptStructureCn: string;
  promptStructureEn: string;
  fixedRatio?: string;
  schematic: LayoutSchematicKind;
  image?: string;
}

export interface StyleItem {
  id: string;
  title: string;
  englishName: string;
  category: ConcreteStyleCategory;
  sourceRepo: StyleSourceRepo;
  enabled: boolean;
  featured?: boolean;
  referenceArtist?: string;
  description: string;
  visualTraitsCn: string;
  visualTraitsEn: string;
  skillSystemPrompt: string;
  negativePrompt: string;
  sceneOverrides?: Partial<Record<PurposeKind, string>>;
  defaultRatio?: string;
  defaultColorId?: string;
  recommendedKinds: PurposeKind[];
  image: string;
  palettePreview: string[];
  updatedAt?: string;
}

export interface ColorPaletteItem {
  id: string;
  name: string;
  englishName: string;
  hex: string;
  secondaryHex: string;
  paperHex: string;
  group: ColorGroup;
  mood: string;
}

export type ImageTextMode = 'overlay' | 'ai-title' | 'no-text';

export type GenerationCountOption = 'auto' | 1 | 2 | 3 | 4;

export type OverlayPreset =
  | 'editorial-top'
  | 'magazine-bottom'
  | 'split-left'
  | 'infographic-cards'
  | 'comic-caption'
  | 'minimal-center';

export type StyleOrnamentKind =
  | 'hairline'
  | 'double-rule'
  | 'seal-dot'
  | 'quote-mark'
  | 'index-line'
  | 'none';

export interface StyleTypographyProfile {
  label: string;
  fontFamily: string;
  headlineWeight: number;
  subtitleWeight: number;
  letterSpacingRatio: number;
  ornament: StyleOrnamentKind;
  inkDark: string;
  inkLight: string;
  accentHex: string;
  outlineWidthRatio: number;
  softShadowBlur: number;
}

export interface ExtractedCopySpec {
  headline: string;
  subtitle: string;
  bullets: string[];
  bubbles: string[];
  visualScene: string;
}

export interface TypographyOverlayConfig {
  enabled: boolean;
  preset: OverlayPreset;
  layoutTitle?: string;
  layoutSchematic?: LayoutSchematicKind;
  styleProfile: StyleTypographyProfile;
  headline: string;
  subtitle: string;
  items: string[];
  kicker?: string;
}

export interface InImageTextBinding {
  text: string;
  placement: string;
  styleHint?: string;
}

export interface GeneratedImageItem {
  imageUrl: string;
  compiledPrompt?: string;
  sceneBeat?: string;
  inImageTexts?: InImageTextBinding[];
  overlayConfig?: TypographyOverlayConfig;
  variationLabel?: string;
}

export interface GeneratedImageArtifact {
  imageUrl: string;
  images?: GeneratedImageItem[];
  promptText: string;
  compiledPrompt?: string;
  characterSheet?: string;
  usedVisualDirector?: boolean;
  seed?: number;
  modelLabel: string;
  ratio: string;
  createdAt: string;
  textMode: ImageTextMode;
  overlayConfig?: TypographyOverlayConfig;
}

export interface CreationDraft {
  kind: PurposeKind;
  topic: string;
  characterAnchor?: string;
  customImageText?: string;
  layoutId: string;
  styleId: string;
  primaryColorId: string;
  accentColorIds: string[];
  ratio: string;
  textMode?: ImageTextMode;
  batchCount?: GenerationCountOption;
}

export interface PromptHistoryRecord {
  id: string;
  type: 'prompt' | 'image';
  createdAt: string;
  format: PromptFormat;
  usedAi: boolean;
  promptText: string;
  promptItems?: Array<{ label: string; text: string }>;
  compiledPrompt?: string;
  characterSheet?: string;
  usedVisualDirector?: boolean;
  seed?: number;
  imageUrl?: string;
  images?: GeneratedImageItem[];
  modelLabel?: string;
  textMode?: ImageTextMode;
  overlayConfig?: TypographyOverlayConfig;
  draft: CreationDraft;
}

export interface InspirationPreset {
  id: string;
  title: string;
  subtitle: string;
  purposeLabel: string;
  draft: CreationDraft;
}

export interface UserTemplate {
  id: string;
  name: string;
  pinned?: boolean;
  createdAt: string;
  updatedAt: string;
  format: PromptFormat;
  draft: {
    kind: PurposeKind;
    layoutId: string;
    styleId: string;
    primaryColorId: string;
    accentColorIds: string[];
    ratio: string;
    batchCount?: GenerationCountOption;
    characterAnchor?: string;
    topicPrefix?: string;
  };
}

export type AuthMethod = 'email' | 'phone';
export type LegacyAuthMethod = AuthMethod | 'username';

export interface CreditLogEntry {
  id: string;
  title: string;
  detail: string;
  delta: string;
  createdAt: string;
}

export interface UserSession {
  accountKey: string;
  authType: AuthMethod;
  displayName: string;
  email?: string;
  phone?: string;
  username?: string;
  creditsGift: number;
  creditsRedeem: number;
  creditsPaid: number;
  creditsReserved: number;
  creditsRefundFrozen: number;
  joinedAt: string;
  waitlistSubscribed: boolean;
  redeemedCodes: string[];
  creditLogs: CreditLogEntry[];
}

export interface AdminUser {
  username: string;
  role: 'admin';
}

export interface AdminStatus {
  initialized: boolean;
  envConfigured: boolean;
  adminUsername?: string;
}

export type ImageProviderType = 'qwen' | 'jimeng' | 'gemini' | 'openai-compatible';

export interface ImageModelPublicConfig {
  id: string;
  label: string;
  provider: ImageProviderType;
  modelName: string;
  isDefault: boolean;
  supportedRatios: string[];
}

export interface ImageModelAdminConfig extends ImageModelPublicConfig {
  baseUrl: string;
  enabled: boolean;
  hasApiKey: boolean;
  apiKeyMasked: string;
  keySource: 'stored' | 'env' | 'none';
  updatedAt?: string;
}

export interface ImageModelUpsertInput {
  id?: string;
  label: string;
  provider: ImageProviderType;
  modelName: string;
  baseUrl?: string;
  apiKey?: string;
  enabled: boolean;
  isDefault?: boolean;
  supportedRatios?: string[];
}

export interface ServerUserQuota {
  accountKey: string;
  displayName?: string;
  authType?: LegacyAuthMethod;
  creditsGift: number;
  creditsRedeem: number;
  creditsPaid: number;
  totalCredits: number;
  usedCount: number;
  promptCount?: number;
  imageSuccessCount?: number;
  loginCount?: number;
  createdAt?: string;
  lastActiveAt?: string;
  redeemedCodes: string[];
  creditLogs: CreditLogEntry[];
}

export interface AdminUserSummary {
  accountKey: string;
  displayName: string;
  authType: LegacyAuthMethod;
  email?: string;
  phone?: string;
  hasPassword?: boolean;
  emailVerified?: boolean;
  disabled?: boolean;
  creditsGift: number;
  creditsRedeem: number;
  creditsPaid: number;
  totalCredits: number;
  usedCount: number;
  imageSuccessCount: number;
  promptCount: number;
  loginCount: number;
  redeemedCodes: string[];
  createdAt: string;
  lastActiveAt: string;
  creditLogs: CreditLogEntry[];
}

export interface AdminUsersOverview {
  totalUsers: number;
  activeTodayUsers: number;
  emailRegisteredUsers: number;
  phoneRegisteredUsers: number;
  disabledUsers: number;
  totalImagesGenerated: number;
  totalPromptsGenerated: number;
  totalRemainingCredits: number;
  totalCodeRedemptions: number;
  users: AdminUserSummary[];
}

export interface RedeemCodeRedemption {
  accountKey: string;
  displayName: string;
  redeemedAt: string;
}

export interface RedeemCodeRecord {
  code: string;
  credits: number;
  maxUses: number;
  usedCount: number;
  enabled: boolean;
  note: string;
  createdAt: string;
  expiresAt?: string;
  createdBy: string;
  redemptions: RedeemCodeRedemption[];
}

export interface CreateRedeemCodesInput {
  count?: number;
  credits?: number;
  maxUses?: number;
  prefix?: string;
  note?: string;
  expiresAt?: string;
  createdBy?: string;
}

export type EmailProviderType = 'none' | 'smtp' | 'resend';

export type AlipayMode = 'demo' | 'sandbox' | 'live';

export interface CreditPlan {
  id: string;
  name: string;
  subtitle: string;
  credits: number;
  bonusCredits: number;
  amountFen: number;
  priceYuan: string;
  unitPriceLabel: string;
  badge?: string;
  recommended?: boolean;
}

export type PaymentOrderStatus = 'pending' | 'paid' | 'closed';

export interface PaymentOrderRecord {
  orderNo: string;
  accountKey: string;
  displayName: string;
  planId: string;
  planName: string;
  credits: number;
  amountFen: number;
  priceYuan: string;
  channel: 'alipay';
  mode: AlipayMode;
  status: PaymentOrderStatus;
  alipayTradeNo?: string;
  createdAt: string;
  paidAt?: string;
}

export interface PublicSystemSettings {
  siteName: string;
  defaultAuthTab: AuthMethod;
  allowRegistration: boolean;
  allowGuestUsernameLogin: boolean;
  requireEmailVerification: boolean;
  emailDeliveryReady: boolean;
  defaultFreeCredits: number;
  maxBatchCount: number;
  announcementEnabled: boolean;
  announcementText: string;
  alipayMode: AlipayMode;
  alipayConfigured: boolean;
}

export interface AdminSystemSettings extends PublicSystemSettings {
  emailProvider: EmailProviderType;
  emailFromName: string;
  emailFromAddress: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  hasSmtpPass: boolean;
  smtpPassMasked: string;
  hasResendApiKey: boolean;
  resendApiKeyMasked: string;
  alipayAppId: string;
  alipayGatewayUrl: string;
  alipayNotifyUrl: string;
  hasAlipayPrivateKey: boolean;
  alipayPrivateKeyMasked: string;
  hasAlipayPublicKey: boolean;
  alipayPublicKeyMasked: string;
  alipayKeySource: 'env' | 'stored' | 'none';
  updatedAt?: string;
}

export interface SystemSettingsUpdateInput {
  siteName?: string;
  defaultAuthTab?: AuthMethod;
  allowRegistration?: boolean;
  allowGuestUsernameLogin?: boolean;
  requireEmailVerification?: boolean;
  defaultFreeCredits?: number;
  maxBatchCount?: number;
  announcementEnabled?: boolean;
  announcementText?: string;
  emailProvider?: EmailProviderType;
  emailFromName?: string;
  emailFromAddress?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUser?: string;
  smtpPass?: string;
  clearSmtpPass?: boolean;
  resendApiKey?: string;
  clearResendApiKey?: boolean;
  alipayMode?: AlipayMode;
  alipayAppId?: string;
  alipayGatewayUrl?: string;
  alipayNotifyUrl?: string;
  alipayPrivateKey?: string;
  clearAlipayPrivateKey?: boolean;
  alipayPublicKey?: string;
  clearAlipayPublicKey?: boolean;
}

export interface ReferralSummary {
  inviteCode: string;
  rewardPerInvite: number;
  inviteeBonus: number;
  maxRewardedInvitees: number;
  totalInvited: number;
  rewardedCount: number;
  remainingRewardSlots: number;
  totalCreditsEarned: number;
  invitedBy: {
    inviterDisplayName: string;
    inviteCode: string;
    bonusCredits: number;
    createdAt: string;
  } | null;
  records: Array<{
    id: string;
    inviteeDisplayName: string;
    inviterRewardCredits: number;
    createdAt: string;
  }>;
}

export interface ReferralPublicInfo {
  valid: boolean;
  inviteCode: string;
  inviterName: string;
  rewardPerInvite: number;
  inviteeBonus: number;
  maxRewardedInvitees: number;
  inviterHasSlots: boolean;
}





