"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { PaymentPolicy } from "@prisma/client";
import { ORDER_CAPS } from "@/lib/shared-domain";
import type { PublicProductDto, PublicStorefrontDto } from "@/lib/public-storefront";

export const CART_STORAGE_KEY = "udyamsaheli_cart_v1";

export interface CartItem {
  productId: string;
  title: string;
  pricePaise: number;
  unit: string;
  quantity: number;
}

export interface StoredCart {
  storefrontId: string;
  storefrontSlug: string;
  storefrontName: string;
  paymentPolicy: PaymentPolicy;
  advancePercent: number | null;
  items: CartItem[];
}

export type CartStorefrontInput = Pick<
  PublicStorefrontDto,
  "id" | "slug" | "name" | "acceptingOrders" | "pickupEnabled" | "deliveryFees" | "paymentPolicy" | "advancePercent" | "products"
>;

export interface PendingStoreSwitch {
  product: PublicProductDto;
  quantity: number;
}

interface CartContextValue {
  store: CartStorefrontInput;
  cart: StoredCart | null;
  hydrated: boolean;
  isDrawerOpen: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
  pendingSwitch: PendingStoreSwitch | null;
  confirmStoreSwitch: () => void;
  cancelStoreSwitch: () => void;
  syncNotice: string | null;
  clearSyncNotice: () => void;
  addItem: (product: PublicProductDto, quantity?: number) => void;
  updateQuantity: (productId: string, quantity: number) => void;
  removeItem: (productId: string) => void;
  clearCart: () => void;
  getItemQuantity: (productId: string) => number;
}

const CartContext = createContext<CartContextValue | null>(null);

const VALID_PAYMENT_POLICIES = new Set<PaymentPolicy>([
  "FULL_ON_PICKUP",
  "ADVANCE_PERCENT",
  "FULL_UPFRONT",
]);

export function parseStoredCart(raw: string | null): StoredCart | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const obj = parsed as Record<string, unknown>;
    if (
      typeof obj.storefrontId !== "string" ||
      !obj.storefrontId ||
      typeof obj.storefrontSlug !== "string" ||
      !obj.storefrontSlug ||
      typeof obj.storefrontName !== "string" ||
      !VALID_PAYMENT_POLICIES.has(obj.paymentPolicy as PaymentPolicy) ||
      !Array.isArray(obj.items)
    ) {
      return null;
    }

    const advancePercent =
      obj.advancePercent === null ||
      (typeof obj.advancePercent === "number" && Number.isInteger(obj.advancePercent))
        ? (obj.advancePercent as number | null)
        : null;

    const items: CartItem[] = [];
    const seenIds = new Set<string>();
    for (const entry of obj.items) {
      if (!entry || typeof entry !== "object") continue;
      const item = entry as Record<string, unknown>;
      if (
        typeof item.productId !== "string" ||
        !item.productId ||
        seenIds.has(item.productId) ||
        typeof item.title !== "string" ||
        typeof item.unit !== "string" ||
        typeof item.pricePaise !== "number" ||
        !Number.isInteger(item.pricePaise) ||
        item.pricePaise < 0 ||
        typeof item.quantity !== "number" ||
        !Number.isInteger(item.quantity) ||
        item.quantity < 1
      ) {
        continue;
      }
      seenIds.add(item.productId);
      items.push({
        productId: item.productId,
        title: item.title,
        pricePaise: item.pricePaise,
        unit: item.unit,
        quantity: Math.min(item.quantity, ORDER_CAPS.MAX_ITEM_QUANTITY),
      });
      if (items.length >= ORDER_CAPS.MAX_LINE_ITEMS_PER_ORDER) break;
    }

    if (items.length === 0) return null;

    return {
      storefrontId: obj.storefrontId,
      storefrontSlug: obj.storefrontSlug,
      storefrontName: obj.storefrontName,
      paymentPolicy: obj.paymentPolicy as PaymentPolicy,
      advancePercent,
      items,
    };
  } catch {
    return null;
  }
}

export function writeStoredCart(cart: StoredCart | null): void {
  if (typeof window === "undefined") return;
  try {
    if (!cart || cart.items.length === 0) {
      window.localStorage.removeItem(CART_STORAGE_KEY);
    } else {
      window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
    }
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

function reconcileCartWithStore(
  cart: StoredCart | null,
  store: CartStorefrontInput
): { nextCart: StoredCart | null; changed: boolean } {
  if (!cart || cart.storefrontId !== store.id) {
    return { nextCart: cart, changed: false };
  }

  const productMap = new Map(store.products.map((p) => [p.id, p]));
  let changed =
    cart.storefrontSlug !== store.slug ||
    cart.storefrontName !== store.name ||
    cart.paymentPolicy !== store.paymentPolicy ||
    cart.advancePercent !== store.advancePercent;

  const nextItems: CartItem[] = [];
  for (const item of cart.items) {
    const product = productMap.get(item.productId);
    if (!product || (!product.inStock && !product.isMadeToOrder)) {
      changed = true;
      continue;
    }
    const clampedQty = Math.min(
      Math.max(1, item.quantity),
      ORDER_CAPS.MAX_ITEM_QUANTITY
    );
    if (
      product.title !== item.title ||
      product.pricePaise !== item.pricePaise ||
      product.unit !== item.unit ||
      clampedQty !== item.quantity
    ) {
      changed = true;
    }
    nextItems.push({
      productId: product.id,
      title: product.title,
      pricePaise: product.pricePaise,
      unit: product.unit,
      quantity: clampedQty,
    });
  }

  if (nextItems.length === 0) {
    return { nextCart: null, changed: true };
  }

  if (!changed) {
    return { nextCart: cart, changed: false };
  }

  return {
    nextCart: {
      storefrontId: store.id,
      storefrontSlug: store.slug,
      storefrontName: store.name,
      paymentPolicy: store.paymentPolicy,
      advancePercent: store.advancePercent,
      items: nextItems,
    },
    changed: true,
  };
}

export type CartShop = Omit<CartStorefrontInput, "products">;
type AddResult =
  | { kind: "added"; cart: StoredCart }
  | { kind: "switch" }
  | { kind: "notice"; message: string };

export function addCartProduct(
  current: StoredCart | null, store: CartShop, product: Omit<PublicProductDto, "description">, quantity = 1
): AddResult {
  if (!store.acceptingOrders || (!product.inStock && !product.isMadeToOrder)) {
    return { kind: "notice", message: "This product is unavailable." };
  }
  if (current && current.items.length && current.storefrontId !== store.id) {
    return { kind: "switch" };
  }
  const items = current?.storefrontId === store.id ? [...current.items] : [];
  const index = items.findIndex(item => item.productId === product.id);
  if (index < 0 && items.length >= ORDER_CAPS.MAX_LINE_ITEMS_PER_ORDER) {
    return { kind: "notice", message: "Your cart has reached the maximum number of different items." };
  }
  const count = Math.max(1, quantity) + (items[index]?.quantity ?? 0);
  if (count > ORDER_CAPS.MAX_ITEM_QUANTITY) {
    return { kind: "notice", message: "Maximum quantity reached for this item." };
  }
  items[index < 0 ? items.length : index] = {
    productId: product.id, title: product.title, pricePaise: product.pricePaise,
    unit: product.unit, quantity: count,
  };
  return {
    kind: "added",
    cart: {
      storefrontId: store.id, storefrontSlug: store.slug, storefrontName: store.name,
      paymentPolicy: store.paymentPolicy, advancePercent: store.advancePercent, items,
    },
  };
}

export function CartProvider({
  store,
  children,
}: {
  store: CartStorefrontInput;
  children: React.ReactNode;
}) {
  const [cart, setCart] = useState<StoredCart | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<PendingStoreSwitch | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    Promise.resolve().then(() => {
      if (!active) return;
      const loaded = parseStoredCart(window.localStorage.getItem(CART_STORAGE_KEY));
      const { nextCart, changed } = reconcileCartWithStore(loaded, store);
      if (changed) {
        writeStoredCart(nextCart);
        setSyncNotice(
          "Your cart was updated to match the shop's latest prices, policy, or availability."
        );
      }
      setCart(nextCart);
      setHydrated(true);
    });

    function handleStorage(event: StorageEvent) {
      if (event.key !== CART_STORAGE_KEY) return;
      const loaded = parseStoredCart(event.newValue);
      const { nextCart } = reconcileCartWithStore(loaded, store);
      setCart(nextCart);
    }

    window.addEventListener("storage", handleStorage);
    return () => {
      active = false;
      window.removeEventListener("storage", handleStorage);
    };
  }, [store]);

  const commitCart = useCallback((nextCart: StoredCart | null) => {
    const normalized =
      nextCart && nextCart.items.length > 0 ? nextCart : null;
    setCart(normalized);
    writeStoredCart(normalized);
  }, []);

  const addItem = useCallback(
    (product: PublicProductDto, quantity = 1) => {
      const current = parseStoredCart(window.localStorage.getItem(CART_STORAGE_KEY)) ?? cart;
      const result = addCartProduct(current, store, product, quantity);
      if (result.kind === "switch") setPendingSwitch({ product, quantity });
      if (result.kind === "notice") setSyncNotice(result.message);
      if (result.kind === "added") {
        commitCart(result.cart);
        setSyncNotice(null);
      }
    },
    [cart, commitCart, store]
  );

  const confirmStoreSwitch = useCallback(() => {
    if (!pendingSwitch) return;
    const result = addCartProduct(null, store, pendingSwitch.product, pendingSwitch.quantity);
    if (result.kind === "added") commitCart(result.cart);
    setPendingSwitch(null);
    setSyncNotice(null);
    setIsDrawerOpen(true);
  }, [commitCart, store, pendingSwitch]);

  const cancelStoreSwitch = useCallback(() => {
    setPendingSwitch(null);
  }, []);

  const updateQuantity = useCallback(
    (productId: string, quantity: number) => {
      if (!cart || cart.storefrontId !== store.id) return;
      if (quantity <= 0) {
        const nextItems = cart.items.filter((item) => item.productId !== productId);
        commitCart(nextItems.length > 0 ? { ...cart, items: nextItems } : null);
        return;
      }
      const clamped = Math.min(quantity, ORDER_CAPS.MAX_ITEM_QUANTITY);
      commitCart({
        ...cart,
        items: cart.items.map((item) =>
          item.productId === productId ? { ...item, quantity: clamped } : item
        ),
      });
    },
    [cart, commitCart, store.id]
  );

  const removeItem = useCallback(
    (productId: string) => {
      if (!cart || cart.storefrontId !== store.id) return;
      const nextItems = cart.items.filter((item) => item.productId !== productId);
      commitCart(nextItems.length > 0 ? { ...cart, items: nextItems } : null);
    },
    [cart, commitCart, store.id]
  );

  const clearCart = useCallback(() => {
    commitCart(null);
    setIsDrawerOpen(false);
    setSyncNotice(null);
  }, [commitCart]);

  const getItemQuantity = useCallback(
    (productId: string) => {
      if (!cart || cart.storefrontId !== store.id) return 0;
      return cart.items.find((item) => item.productId === productId)?.quantity ?? 0;
    },
    [cart, store.id]
  );

  const openDrawer = useCallback(() => setIsDrawerOpen(true), []);
  const closeDrawer = useCallback(() => setIsDrawerOpen(false), []);
  const clearSyncNotice = useCallback(() => setSyncNotice(null), []);

  const value = useMemo<CartContextValue>(
    () => ({
      store,
      cart,
      hydrated,
      isDrawerOpen,
      openDrawer,
      closeDrawer,
      pendingSwitch,
      confirmStoreSwitch,
      cancelStoreSwitch,
      syncNotice,
      clearSyncNotice,
      addItem,
      updateQuantity,
      removeItem,
      clearCart,
      getItemQuantity,
    }),
    [
      store,
      cart,
      hydrated,
      isDrawerOpen,
      openDrawer,
      closeDrawer,
      pendingSwitch,
      confirmStoreSwitch,
      cancelStoreSwitch,
      syncNotice,
      clearSyncNotice,
      addItem,
      updateQuantity,
      removeItem,
      clearCart,
      getItemQuantity,
    ]
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) {
    throw new Error("useCart must be used within CartProvider");
  }
  return ctx;
}
