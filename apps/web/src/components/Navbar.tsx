"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  Check,
  ChevronDown,
  KeyRound,
  Loader2,
  LogOut,
  MapPin,
  MessageSquareText,
  Package,
  Search,
  ShoppingBag,
  UserCircle,
  X,
} from "lucide-react";
import { DATASET_CITIES, useApp } from "./AppProvider";
import { BrandMark } from "./BrandMark";

export function Navbar() {
  const pathname = usePathname();
  const router = useRouter();
  const {
    user,
    guestCity,
    cityUpdating,
    updateCity,
    searchQuery,
    setSearchQuery,
    cart,
    logout,
    setMobileCartOpen,
  } = useApp();
  const [menuOpen, setMenuOpen] = useState(false);
  const [locationOpen, setLocationOpen] = useState(false);
  const [draftSearch, setDraftSearch] = useState(searchQuery);
  const menuRef = useRef<HTMLDivElement>(null);
  const locationRef = useRef<HTMLDivElement>(null);

  const isOnCatalog = pathname === "/" || pathname === "/restaurants";

  useEffect(() => {
    setDraftSearch(searchQuery);
  }, [searchQuery]);

  useEffect(() => {
    setMenuOpen(false);
    setLocationOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!menuOpen && !locationOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
      if (locationRef.current && !locationRef.current.contains(e.target as Node)) {
        setLocationOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
        setLocationOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen, locationOpen]);

  const handleSelectCity = async (city: string) => {
    setLocationOpen(false);
    await updateCity(city);
  };

  const handleSearchChange = (value: string) => {
    setDraftSearch(value);
    if (isOnCatalog) {
      setSearchQuery(value);
    }
  };

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    setSearchQuery(draftSearch.trim());
    if (!isOnCatalog) {
      router.push("/");
    }
  };

  const handleClearSearch = () => {
    setDraftSearch("");
    setSearchQuery("");
  };

  const activeCity = user ? user.city : guestCity;
  const activeCityLabel = activeCity === "all" ? "All cities" : activeCity;

  const handleLogout = async () => {
    setMenuOpen(false);
    await logout();
    router.push("/login");
  };

  const displayName = user?.name?.trim().split(/\s+/)[0] || "Account";

  return (
    <header className="topbar">
      <div className="brand-cluster">
        <Link href="/" className="brand-link" aria-label="Twiggy Genie Home">
          <BrandMark size={36} />
          <span>
            Twiggy <span style={{ color: "var(--brand)" }}>Genie</span>
          </span>
        </Link>

        <div ref={locationRef} className="location-dropdown-wrap">
          <button
            type="button"
            className={`location-pill ${locationOpen ? "open" : ""}`}
            onClick={() => setLocationOpen((prev) => !prev)}
            disabled={cityUpdating}
            aria-haspopup="listbox"
            aria-expanded={locationOpen}
            aria-label={`Change city (current: ${activeCityLabel})`}
          >
            {cityUpdating ? (
              <Loader2 size={15} className="spin" style={{ color: "var(--brand)", flexShrink: 0 }} />
            ) : (
              <MapPin size={15} style={{ color: "var(--brand)", flexShrink: 0 }} />
            )}
            <span className="location-pill-label">{activeCityLabel}</span>
            <ChevronDown
              size={14}
              style={{
                color: "var(--text-muted)",
                flexShrink: 0,
                transform: locationOpen ? "rotate(180deg)" : "none",
                transition: "transform 0.15s ease",
              }}
            />
          </button>

          {locationOpen && (
            <div role="listbox" aria-label="Select city" className="location-menu">
              <div className="location-menu-title">Select city</div>
              {!user && (
                <button
                  type="button"
                  role="option"
                  aria-selected={activeCity === "all"}
                  className={`location-option ${activeCity === "all" ? "active" : ""}`}
                  onClick={() => void handleSelectCity("all")}
                >
                  <span>All cities</span>
                  {activeCity === "all" && <Check size={14} style={{ color: "var(--brand)" }} />}
                </button>
              )}
              {DATASET_CITIES.map((city) => {
                const isSelected = activeCity.toLowerCase() === city.toLowerCase();
                return (
                  <button
                    key={city}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={`location-option ${isSelected ? "active" : ""}`}
                    onClick={() => void handleSelectCity(city)}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "0.45rem" }}>
                      <MapPin size={13} style={{ color: isSelected ? "var(--brand)" : "var(--text-muted)" }} />
                      {city}
                    </span>
                    {isSelected && <Check size={14} style={{ color: "var(--brand)" }} />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <form
        className="topbar-search"
        role="search"
        onSubmit={handleSearchSubmit}
        aria-label="Search restaurants and dishes"
      >
        <Search size={16} className="topbar-search-icon" aria-hidden="true" />
        <input
          type="text"
          className="topbar-search-input"
          placeholder="Search restaurants or dishes..."
          value={draftSearch}
          onChange={(e) => handleSearchChange(e.target.value)}
          aria-label="Search restaurants or dishes"
        />
        {draftSearch && (
          <button
            type="button"
            className="topbar-search-clear"
            onClick={handleClearSearch}
            aria-label="Clear search"
          >
            <X size={14} />
          </button>
        )}
        <button type="submit" className="topbar-search-btn" aria-label="Search">
          Search
        </button>
      </form>

      <nav className="nav-links" aria-label="Main navigation">
        {user ? (
          <>
            <Link
              href="/chat"
              className={`nav-pill ${pathname.startsWith("/chat") ? "active" : ""}`}
            >
              <MessageSquareText size={16} />
              <span>Genie Chat</span>
            </Link>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setMobileCartOpen(true)}
              aria-label="Open cart"
            >
              <ShoppingBag size={16} />
              <span>{cart?.itemCount ?? 0}</span>
            </button>

            <div ref={menuRef} style={{ position: "relative" }}>
              <button
                type="button"
                className={`nav-pill ${pathname === "/profile" || pathname.startsWith("/orders") || pathname.startsWith("/tokens") || menuOpen ? "active" : ""}`}
                onClick={() => setMenuOpen((prev) => !prev)}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-label="Account menu"
                style={{ cursor: "pointer", border: "1px solid var(--border, #e5e7eb)" }}
              >
                <UserCircle size={16} />
                <span>{displayName}</span>
                <ChevronDown
                  size={14}
                  style={{
                    transform: menuOpen ? "rotate(180deg)" : "none",
                    transition: "transform 0.15s ease",
                  }}
                />
              </button>

              {menuOpen && (
                <div
                  role="menu"
                  aria-label="Account options"
                  style={{
                    position: "absolute",
                    right: 0,
                    top: "calc(100% + 0.45rem)",
                    minWidth: 185,
                    background: "var(--surface, #ffffff)",
                    border: "1px solid var(--border, #e5e7eb)",
                    borderRadius: 12,
                    boxShadow: "0 10px 28px rgba(15, 23, 42, 0.12)",
                    padding: "0.35rem",
                    display: "flex",
                    flexDirection: "column",
                    gap: "0.15rem",
                    zIndex: 100,
                  }}
                >
                  <div
                    style={{
                      padding: "0.45rem 0.65rem 0.4rem",
                      borderBottom: "1px solid var(--border, #e5e7eb)",
                      marginBottom: "0.2rem",
                    }}
                  >
                    <div style={{ fontSize: "0.82rem", fontWeight: 600, color: "var(--text-primary, #0f172a)" }}>
                      {user.name}
                    </div>
                    <div
                      style={{
                        fontSize: "0.73rem",
                        color: "var(--text-muted, #64748b)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {user.email}
                    </div>
                  </div>

                  <Link
                    href="/profile"
                    role="menuitem"
                    onClick={() => setMenuOpen(false)}
                    className="btn btn-ghost btn-sm"
                    style={{
                      justifyContent: "flex-start",
                      width: "100%",
                      gap: "0.55rem",
                      fontWeight: 500,
                    }}
                  >
                    <UserCircle size={15} />
                    <span>Profile</span>
                  </Link>

                  <Link
                    href="/orders"
                    role="menuitem"
                    onClick={() => setMenuOpen(false)}
                    className="btn btn-ghost btn-sm"
                    style={{
                      justifyContent: "flex-start",
                      width: "100%",
                      gap: "0.55rem",
                      fontWeight: 500,
                    }}
                  >
                    <Package size={15} />
                    <span>Orders</span>
                  </Link>

                  <Link
                    href="/tokens"
                    role="menuitem"
                    onClick={() => setMenuOpen(false)}
                    className="btn btn-ghost btn-sm"
                    style={{
                      justifyContent: "flex-start",
                      width: "100%",
                      gap: "0.55rem",
                      fontWeight: 500,
                    }}
                  >
                    <KeyRound size={15} />
                    <span>API Tokens</span>
                  </Link>

                  <div style={{ height: 1, background: "var(--border, #e5e7eb)", margin: "0.2rem 0" }} />

                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleLogout}
                    className="btn btn-ghost btn-sm"
                    style={{
                      justifyContent: "flex-start",
                      width: "100%",
                      gap: "0.55rem",
                      fontWeight: 500,
                      color: "#dc2626",
                    }}
                  >
                    <LogOut size={15} />
                    <span>Log out</span>
                  </button>
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            <Link href="/login" className="btn btn-ghost btn-sm">
              Log in
            </Link>
            <Link href="/signup" className="btn btn-primary btn-sm">
              Sign up
            </Link>
          </>
        )}
      </nav>
    </header>
  );
}
