"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { ApiError, getStoredToken, setStoredToken, twiggyApi } from "../lib/api";
import type { CartData, OrderPreview, UserProfile } from "../lib/types";

interface ConflictRequest {
  dishId: string;
  dishName: string;
  quantity: number;
}

export const DATASET_CITIES = [
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Pune",
  "Chennai",
] as const;

interface AppContextValue {
  user: UserProfile | null;
  authLoading: boolean;
  guestCity: string;
  cityUpdating: boolean;
  updateCity: (city: string) => Promise<void>;
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  cart: CartData | null;
  cartLoading: boolean;
  cartError: string | null;
  preview: OrderPreview | null;
  previewLoading: boolean;
  mobileCartOpen: boolean;
  setMobileCartOpen: (open: boolean) => void;
  setAuthSession: (token: string, profile: UserProfile) => void;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  refreshCart: () => Promise<void>;
  addToCart: (dishId: string, dishName: string, quantity?: number, replaceCart?: boolean) => Promise<boolean>;
  updateCartQty: (id: string, quantity: number) => Promise<void>;
  removeFromCart: (id: string) => Promise<void>;
  openOrderPreview: (allowBudgetOverride?: boolean) => Promise<void>;
  setPreview: (preview: OrderPreview | null) => void;
  clearCartError: () => void;
  conflict: ConflictRequest | null;
  resolveConflict: (replace: boolean) => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [guestCity, setGuestCity] = useState("all");
  const [cityUpdating, setCityUpdating] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [cart, setCart] = useState<CartData | null>(null);
  const [cartLoading, setCartLoading] = useState(false);
  const [cartError, setCartError] = useState<string | null>(null);
  const [preview, setPreview] = useState<OrderPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [conflict, setConflict] = useState<ConflictRequest | null>(null);

  const refreshCart = useCallback(async () => {
    if (!getStoredToken()) {
      setCart(null);
      return;
    }
    setCartLoading(true);
    try {
      const data = await twiggyApi.getCart();
      setCart(data);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setStoredToken(null);
        setUser(null);
        setCart(null);
      }
    } finally {
      setCartLoading(false);
    }
  }, []);

  const refreshProfile = useCallback(async () => {
    if (!getStoredToken()) {
      setUser(null);
      setAuthLoading(false);
      return;
    }
    try {
      const profile = await twiggyApi.getProfile();
      setUser(profile);
      await refreshCart();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setStoredToken(null);
        setUser(null);
        setCart(null);
      }
    } finally {
      setAuthLoading(false);
    }
  }, [refreshCart]);

  const updateCity = useCallback(
    async (city: string) => {
      if (!user) {
        setGuestCity(city);
        return;
      }
      if (city === user.city) return;
      setCityUpdating(true);
      setCartError(null);
      try {
        const updated = await twiggyApi.updateProfile({ city });
        setUser(updated);
        setPreview(null);
        await refreshCart();
      } catch (err) {
        setCartError(err instanceof Error ? err.message : "Could not change city.");
      } finally {
        setCityUpdating(false);
      }
    },
    [user, refreshCart],
  );

  useEffect(() => {
    void refreshProfile();
  }, [refreshProfile]);

  const setAuthSession = useCallback(
    (token: string, profile: UserProfile) => {
      setStoredToken(token);
      setUser(profile);
      void refreshCart();
    },
    [refreshCart],
  );

  const logout = useCallback(async () => {
    try {
      if (getStoredToken()) await twiggyApi.logout();
    } catch {
      // ignore network/expiry errors on logout
    }
    setStoredToken(null);
    setUser(null);
    setCart(null);
    setPreview(null);
    setCartError(null);
  }, []);

  const addToCart = useCallback(
    async (dishId: string, dishName: string, quantity = 1, replaceCart = false) => {
      setCartError(null);
      try {
        const updated = await twiggyApi.addCartItem({ dishId, quantity, replaceCart });
        setCart(updated);
        setPreview(null);
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.code === "CART_RESTAURANT_CONFLICT") {
          setConflict({ dishId, dishName, quantity });
          return false;
        }
        setCartError(err instanceof Error ? err.message : "Could not add dish to cart.");
        return false;
      }
    },
    [],
  );

  const resolveConflict = useCallback(
    async (replace: boolean) => {
      const pending = conflict;
      setConflict(null);
      if (replace && pending) {
        await addToCart(pending.dishId, pending.dishName, pending.quantity, true);
      }
    },
    [conflict, addToCart],
  );

  const updateCartQty = useCallback(async (id: string, quantity: number) => {
    setCartError(null);
    try {
      const updated = await twiggyApi.updateCartItem(id, { quantity });
      setCart(updated);
      setPreview(null);
    } catch (err) {
      setCartError(err instanceof Error ? err.message : "Could not update quantity.");
    }
  }, []);

  const removeFromCart = useCallback(async (id: string) => {
    setCartError(null);
    try {
      const updated = await twiggyApi.removeCartItem(id);
      setCart(updated);
      setPreview(null);
    } catch (err) {
      setCartError(err instanceof Error ? err.message : "Could not remove item.");
    }
  }, []);

  const openOrderPreview = useCallback(async (allowBudgetOverride = false) => {
    setCartError(null);
    setPreviewLoading(true);
    try {
      const data = await twiggyApi.previewOrder({ allowBudgetOverride });
      setPreview(data);
    } catch (err) {
      setCartError(
        err instanceof Error ? err.message : "Could not generate order preview.",
      );
    } finally {
      setPreviewLoading(false);
    }
  }, []);

  return (
    <AppContext.Provider
      value={{
        user,
        authLoading,
        guestCity,
        cityUpdating,
        updateCity,
        searchQuery,
        setSearchQuery,
        cart,
        cartLoading,
        cartError,
        preview,
        previewLoading,
        mobileCartOpen,
        setMobileCartOpen,
        setAuthSession,
        logout,
        refreshProfile,
        refreshCart,
        addToCart,
        updateCartQty,
        removeFromCart,
        openOrderPreview,
        setPreview,
        clearCartError: () => setCartError(null),
        conflict,
        resolveConflict,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used inside AppProvider");
  return ctx;
}
