/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly REACT_APP_ADSENSE_CLIENT?: string;
  readonly REACT_APP_ADSENSE_SLOT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
