/// <reference types="vite/client" />

interface HexaWindowBridge {
  isDesktop: boolean;
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<boolean>;
  isMaximized: () => Promise<boolean>;
  close: () => Promise<void>;
  onMaximizeChange: (callback: (maximized: boolean) => void) => () => void;
}

interface Window {
  hexaWindow?: HexaWindowBridge;
}
