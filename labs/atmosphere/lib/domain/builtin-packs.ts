const DEFAULT_MOTION_POLICY = {
  fpsCap: 30 as const,
  pauseWhenHidden: true,
  reducedMotion: "static" as const,
  mobileDegrade: true,
};

export const DEFAULT_GLSL_FROST_LAYER = {
  enabled: true,
  showThrough: 0.34,
  canvasOpacity: 0.84,
  sidebarOpacity: 0.8,
  composerOpacity: 0.9,
  popoverOpacity: 0.95,
  blurPx: 14,
} as const;

export const RAW_BUILTIN_PACKS = [
  {
    schemaVersion: 1,
    id: "clean-off",
    name: "BB 原生（无叠加）",
    author: "atmosphere-builtin",
    description: "不注入额外主题或特效层，完整保留当前 BB 宿主主题原貌。",
    tokens: null,
    layers: {
      backdrop: { kind: "none" },
      frost: {
        enabled: false,
        showThrough: 0,
        canvasOpacity: 1,
        sidebarOpacity: 1,
        composerOpacity: 1,
        popoverOpacity: 1,
        blurPx: 0,
      },
      frame: {
        sheen: { enabled: false, motion: "still", intensity: "subtle" },
        agentRim: { enabled: false, opacity: 0, reactiveStates: [] },
      },
      composerFx: { kind: "none" },
    },
    motionPolicy: DEFAULT_MOTION_POLICY,
  },
];
