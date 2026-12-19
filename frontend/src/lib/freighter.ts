export const FREIGHTER_INSTALL_URL = "https://www.freighter.app/";

/**
 * Shared adapter contract implemented by every supported wallet. The UI and
 * hooks only talk to this interface so new wallets can be added without
 * touching call sites.
 */
export interface WalletAdapter {
  /** Stable identifier used for selection and persistence. */
  readonly id: WalletId;
  /** Human readable name shown in the wallet picker. */
  readonly name: string;
  /** Where to send users when the wallet is not installed. */
  readonly installUrl: string;
  /** Whether the wallet can be used in the current environment. */
  isAvailable: () => Promise<boolean>;
  /** Requests access and resolves with the connected public key. */
  connect: () => Promise<string>;
  /** Clears the active session for this wallet. */
  disconnect: () => Promise<void>;
  /** Returns the currently connected public key, if any. */
  getPublicKey: () => Promise<string | null>;
  /** Signs a transaction XDR and returns the signed XDR. */
  signTransaction: (xdr: string, opts?: { network?: string }) => Promise<string>;
}

export type WalletId = "freighter" | "xbull" | "albedo" | "lobstr";

export interface WalletDescriptor {
  id: WalletId;
  name: string;
  installUrl: string;
}

export const SUPPORTED_WALLETS: WalletDescriptor[] = [
  { id: "freighter", name: "Freighter", installUrl: FREIGHTER_INSTALL_URL },
  { id: "xbull", name: "xBull", installUrl: "https://xbull.app/" },
  { id: "albedo", name: "Albedo", installUrl: "https://albedo.link/" },
  { id: "lobstr", name: "Lobstr", installUrl: "https://lobstr.co/" },
];

/**
 * Minimal surface of the Stellar Wallets Kit we depend on. The kit is loaded
 * lazily so it stays out of the initial bundle and can be mocked in tests.
 */
export interface StellarWalletsKitLike {
  setWallet?: (id: string) => void;
  openModal?: (opts?: unknown) => Promise<void>;
  getPublicKey: () => Promise<unknown>;
  signTransaction?: (xdr: string, opts?: unknown) => Promise<unknown>;
  disconnect?: () => Promise<void>;
}

let kitModulePromise: Promise<StellarWalletsKitLike | null> | null = null;

/**
 * Dynamically imports Stellar Wallets Kit. Returns null when the module is
 * unavailable (SSR, not installed, or a transient failure).
 */
export async function loadStellarWalletsKit(): Promise<StellarWalletsKitLike | null> {
  if (typeof window === "undefined") return null;
  if (!kitModulePromise) {
    kitModulePromise = import("@creit.tech/stellar-wallets-kit")
      .then((mod) => {
        const candidate = mod as unknown as {
          StellarWalletsKit?: StellarWalletsKitLike;
          default?: StellarWalletsKitLike;
        };
        return candidate.StellarWalletsKit ?? candidate.default ?? (mod as unknown as StellarWalletsKitLike);
      })
      .catch(() => {
        kitModulePromise = null;
        return null;
      });
  }
  return kitModulePromise;
}

function extractPublicKey(value: unknown): string | null {
  if (typeof value === "string") return value || null;
  if (value && typeof value === "object") {
    const key = (value as { publicKey?: unknown; address?: unknown }).publicKey ??
      (value as { address?: unknown }).address;
    if (typeof key === "string" && key) return key;
  }
  return null;
}

function extractSignedXdr(value: unknown): string | null {
  if (typeof value === "string") return value || null;
  if (value && typeof value === "object") {
    const signed = (value as { signedTxXdr?: unknown; signedXDR?: unknown }).signedTxXdr ??
      (value as { signedXDR?: unknown }).signedXDR;
    if (typeof signed === "string" && signed) return signed;
  }
  return null;
}

function createKitAdapter(descriptor: WalletDescriptor): WalletAdapter {
  const { id, name, installUrl } = descriptor;

  return {
    id,
    name,
    installUrl,
    async isAvailable() {
      const kit = await loadStellarWalletsKit();
      return Boolean(kit);
    },
    async connect() {
      const kit = await loadStellarWalletsKit();
      if (!kit) {
        throw new Error(`${name} is not available. Install the wallet or try again later.`);
      }
      if (typeof kit.setWallet === "function") {
        kit.setWallet(id);
      }
      const publicKey = await kit.getPublicKey();
      const address = extractPublicKey(publicKey);
      if (!address) {
        throw new Error(`Unable to retrieve your ${name} address.`);
      }
      return address;
    },
    async disconnect() {
      const kit = await loadStellarWalletsKit();
      if (kit && typeof kit.disconnect === "function") {
        await kit.disconnect();
      }
    },
    async getPublicKey() {
      const kit = await loadStellarWalletsKit();
      if (!kit) return null;
      try {
        if (typeof kit.setWallet === "function") {
          kit.setWallet(id);
        }
        return extractPublicKey(await kit.getPublicKey());
      } catch {
        return null;
      }
    },
    async signTransaction(xdr: string, opts?: { network?: string }) {
      const kit = await loadStellarWalletsKit();
      if (!kit || typeof kit.signTransaction !== "function") {
        throw new Error(`${name} cannot sign transactions right now.`);
      }
      if (typeof kit.setWallet === "function") {
        kit.setWallet(id);
      }
      const signed = await kit.signTransaction(xdr, opts);
      const signedXdr = extractSignedXdr(signed);
      if (!signedXdr) {
        throw new Error(`${name} did not return a signed transaction.`);
      }
      return signedXdr;
    },
  };
}

export const walletAdapters: Record<WalletId, WalletAdapter> = {
  freighter: createKitAdapter(SUPPORTED_WALLETS[0]),
  xbull: createKitAdapter(SUPPORTED_WALLETS[1]),
  albedo: createKitAdapter(SUPPORTED_WALLETS[2]),
  lobstr: createKitAdapter(SUPPORTED_WALLETS[3]),
};

export const walletList: WalletAdapter[] = SUPPORTED_WALLETS.map((w) => walletAdapters[w.id]);

export function getWalletAdapter(id: WalletId): WalletAdapter {
  return walletAdapters[id];
}

/**
 * Shape of the subset of the Freighter API we rely on. The SDK is loaded
 * lazily so it is not part of the initial bundle.
 */
export interface FreighterApi {
  getPublicKey: () => Promise<unknown>;
  isConnected: () => Promise<unknown>;
  getNetworkDetails: () => Promise<unknown>;
}

let freighterModulePromise: Promise<FreighterApi | null> | null = null;

/**
 * Dynamically imports the Freighter SDK. The module is only fetched the first
 * time a wallet interaction is initiated; subsequent calls reuse the promise.
 * Returns null when the SDK cannot be loaded (e.g. not installed / SSR).
 */
export async function loadFreighter(): Promise<FreighterApi | null> {
  if (typeof window === "undefined") return null;
  if (!freighterModulePromise) {
    freighterModulePromise = import("@stellar/freighter-api")
      .then((mod) => mod as unknown as FreighterApi)
      .catch(() => {
        // Allow a later retry if the import failed transiently.
        freighterModulePromise = null;
        return null;
      });
  }
  return freighterModulePromise;
}

export const EXPECTED_NETWORK = "TESTNET";

export type WalletConnectionStatus =
  | "idle"
  | "connecting"
  | "connected"
  | "not-installed"
  | "wrong-network"
  | "error";

export interface WalletConnectionState {
  status: WalletConnectionStatus;
  address: string | null;
  network: string | null;
  message: string;
  installUrl?: string;
}

export const initialWalletState: WalletConnectionState = {
  status: "idle",
  address: null,
  network: null,
  message: "",
};

export function truncateAddress(address: string, lead = 6, tail = 4): string {
  if (!address) return "";
  if (address.length <= lead + tail + 3) return address;
  return `${address.slice(0, lead)}...${address.slice(-tail)}`;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to failure
  }
  return false;
}

function isFreighterAvailable(): boolean {
  if (typeof window === "undefined") return false;
  const win = window as unknown as { freighter?: unknown; freighterApi?: unknown };
  return Boolean(win.freighter || win.freighterApi);
}

export async function connectWallet(): Promise<WalletConnectionState> {
  if (!isFreighterAvailable()) {
    return {
      status: "not-installed",
      address: null,
      network: null,
      message:
        "Freighter wallet was not detected. Install the Freighter extension to connect your Stellar wallet.",
      installUrl: FREIGHTER_INSTALL_URL,
    };
  }

  try {
    const freighter = await loadFreighter();
    if (!freighter) {
      return {
        status: "not-installed",
        address: null,
        network: null,
        message:
          "Freighter wallet was not detected. Install the Freighter extension to connect your Stellar wallet.",
        installUrl: FREIGHTER_INSTALL_URL,
      };
    }

    const connected = await freighter.isConnected();
    if (!connected || (typeof connected === "object" && !connected.isConnected)) {
      return {
        status: "error",
        address: null,
        network: null,
        message: "Freighter is installed but not connected. Open the extension and try again.",
      };
    }

    const networkDetails = await freighter.getNetworkDetails();
    const network =
      typeof networkDetails === "object" && networkDetails !== null
        ? (networkDetails as { network?: string }).network ?? null
        : null;

    if (network && network.toUpperCase() !== EXPECTED_NETWORK) {
      return {
        status: "wrong-network",
        address: null,
        network,
        message: `Wrong network detected (${network}). Switch Freighter to ${EXPECTED_NETWORK} and reconnect.`,
      };
    }

    const publicKey = await freighter.getPublicKey();
    const address =
      typeof publicKey === "string"
        ? publicKey
        : (publicKey as { publicKey?: string })?.publicKey ?? null;

    if (!address) {
      return {
        status: "error",
        address: null,
        network,
        message: "Unable to retrieve your wallet address. Please approve the connection in Freighter.",
      };
    }

    return {
      status: "connected",
      address,
      network,
      message: "Wallet connected successfully.",
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Unknown error";
    return {
      status: "error",
      address: null,
      network: null,
      message: `Wallet connection failed: ${detail}`,
    };
  }
}

export interface WalletStatusSnapshot {
  isConnected: boolean;
  address: string | null;
  network: string | null;
}

/**
 * Reads the current wallet status from Freighter. Returns null when the SDK
 * cannot be loaded or the extension is unavailable.
 */
export async function getWalletStatus(): Promise<WalletStatusSnapshot | null> {
  const freighter = await loadFreighter();
  if (!freighter) return null;

  try {
    const connected = await freighter.isConnected();
    const isConn =
      typeof connected === "boolean"
        ? connected
        : Boolean((connected as { isConnected?: boolean } | null)?.isConnected);

    if (!isConn) {
      return { isConnected: false, address: null, network: null };
    }

    const networkDetails = await freighter.getNetworkDetails();
    const network =
      typeof networkDetails === "object" && networkDetails !== null
        ? (networkDetails as { network?: string }).network ?? null
        : null;

    const publicKey = await freighter.getPublicKey();
    const address =
      typeof publicKey === "string"
        ? publicKey
        : (publicKey as { publicKey?: string })?.publicKey ?? null;

    return { isConnected: Boolean(address), address, network };
  } catch {
    return { isConnected: false, address: null, network: null };
  }
}

/**
 * Polls Freighter for connection/network changes and invokes `onChange` with
 * the latest snapshot. Returns a cleanup function that stops polling.
 */
export function pollWalletStatus(
  onChange: (snapshot: WalletStatusSnapshot | null) => void,
  intervalMs = 3000,
): () => void {
  if (typeof window === "undefined") return () => {};

  let active = true;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const tick = async () => {
    if (!active) return;
    const snapshot = await getWalletStatus();
    if (!active) return;
    onChange(snapshot);
    if (active) {
      timer = setTimeout(tick, intervalMs);
    }
  };

  void tick();

  return () => {
    active = false;
    if (timer) clearTimeout(timer);
  };
}
