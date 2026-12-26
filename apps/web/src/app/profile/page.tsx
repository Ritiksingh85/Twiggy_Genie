"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, Loader2, ShieldAlert } from "lucide-react";
import { twiggyApi } from "../../lib/api";
import type { UserDiet } from "../../lib/types";
import { useApp } from "../../components/AppProvider";

const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const KNOWN_ALLERGENS = ["dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"];

export default function ProfilePage() {
  const { user, authLoading, refreshProfile } = useApp();
  const [name, setName] = useState("");
  const [city, setCity] = useState("Bengaluru");
  const [address, setAddress] = useState("");
  const [diet, setDiet] = useState<UserDiet>("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    setName(user.name);
    setCity(user.city);
    setAddress(user.address?.line1 ?? "");
    setDiet(user.diet);
    setAllergens(user.allergens);
  }, [user]);

  if (authLoading) {
    return (
      <div className="page-container">
        <Loader2 size={22} className="spin" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="page-container">
        <div className="card" style={{ padding: "2rem", textAlign: "center" }}>
          <p>Please log in to manage your dietary profile.</p>
          <Link href="/login" className="btn btn-primary">Log in</Link>
        </div>
      </div>
    );
  }

  const toggleAllergen = (a: string) => {
    setSaved(false);
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      await twiggyApi.updateProfile({
        name,
        city,
        address,
        diet,
        allergens,
      });
      await refreshProfile();
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save profile.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <main className="page-container" style={{ maxWidth: 680 }}>
      <h1 style={{ margin: "0 0 0.35rem" }}>Profile & Dietary Safety</h1>
      <p style={{ margin: "0 0 1.25rem", color: "var(--text-secondary)", fontSize: "0.92rem" }}>
        These preferences are enforced by the Twiggy backend on every search, cart mutation, and order preview.
      </p>

      <div className="card" style={{ padding: "1.5rem" }}>
        <form onSubmit={handleSave} style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
          <div className="field">
            <label htmlFor="prof-name">Full Name</label>
            <input id="prof-name" className="input" required value={name} onChange={(e) => setName(e.target.value)} />
          </div>

          <div className="field">
            <label htmlFor="prof-email">Email (read-only)</label>
            <input id="prof-email" className="input" value={user.email} disabled />
          </div>

          <div className="field">
            <label htmlFor="prof-city">City</label>
            <select id="prof-city" className="select" value={city} onChange={(e) => setCity(e.target.value)}>
              {CITIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>

          <div className="field">
            <label htmlFor="prof-address">Default Delivery Address</label>
            <input id="prof-address" className="input" required value={address} onChange={(e) => setAddress(e.target.value)} />
          </div>

          <div className="field">
            <label htmlFor="prof-diet">Dietary Restriction</label>
            <select id="prof-diet" className="select" value={diet} onChange={(e) => setDiet(e.target.value as UserDiet)}>
              <option value="veg">Vegetarian</option>
              <option value="jain">Jain</option>
              <option value="eggetarian">Eggetarian</option>
              <option value="nonveg">Non-Vegetarian</option>
            </select>
          </div>

          <div className="field">
            <label>Excluded Allergens (dataset taxonomy)</label>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.45rem" }}>
              {KNOWN_ALLERGENS.map((a) => (
                <button
                  key={a}
                  type="button"
                  className={`btn btn-sm ${allergens.includes(a) ? "btn-primary" : "btn-secondary"}`}
                  onClick={() => toggleAllergen(a)}
                >
                  {a.replace("_", " ")}
                </button>
              ))}
            </div>
            <div className="alert alert-info" style={{ marginTop: "0.5rem", fontSize: "0.8rem" }}>
              <ShieldAlert size={16} style={{ flexShrink: 0 }} />
              <span>
                Updating your profile automatically invalidates any active unconfirmed order previews.
              </span>
            </div>
          </div>

          {error && <div className="alert alert-error" role="alert">{error}</div>}
          {saved && (
            <div className="alert alert-success" role="status">
              <CheckCircle2 size={16} /> Profile saved!
            </div>
          )}

          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? <><Loader2 size={16} className="spin" /> Saving...</> : "Save Preferences"}
          </button>
        </form>
      </div>
    </main>
  );
}
