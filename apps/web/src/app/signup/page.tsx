"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { twiggyApi } from "../../lib/api";
import type { UserDiet } from "../../lib/types";
import { useApp } from "../../components/AppProvider";
import { BrandMark } from "../../components/BrandMark";

const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const ALLERGEN_OPTIONS = ["dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"];

export default function SignupPage() {
  const router = useRouter();
  const { setAuthSession } = useApp();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [city, setCity] = useState("Bengaluru");
  const [address, setAddress] = useState("");
  const [diet, setDiet] = useState<UserDiet>("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    const trimmedEmail = email.trim();
    if (!trimmedName) {
      setError("Please enter your full name.");
      return;
    }
    if (!trimmedEmail) {
      setError("Please enter a valid email address.");
      return;
    }
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await twiggyApi.signup({
        name: trimmedName,
        email: trimmedEmail,
        password,
        city,
        address: address.trim() || undefined,
        diet,
        allergens,
      });
      setAuthSession(res.token, res.user);
      router.push("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create account.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="auth-page">
      <div className="card auth-card" style={{ maxWidth: 520 }}>
        <div style={{ textAlign: "center", marginBottom: "1.25rem" }}>
          <div style={{ display: "flex", justifyContent: "center", marginBottom: "0.65rem" }}>
            <BrandMark size={48} />
          </div>
          <h1 style={{ margin: 0, fontSize: "1.5rem" }}>Create your account</h1>
          <p style={{ margin: "0.25rem 0 0", color: "var(--text-muted)", fontSize: "0.88rem" }}>
            Your dietary and allergen profile is enforced on every order
          </p>
        </div>

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "0.9rem" }}>
          <div className="field">
            <label htmlFor="su-name">Full Name</label>
            <input id="su-name" className="input" maxLength={120} required value={name} onChange={(e) => setName(e.target.value)} />
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
            <div className="field">
              <label htmlFor="su-email">Email</label>
              <input id="su-email" type="email" className="input" maxLength={254} required value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="su-password">Password</label>
              <input id="su-password" type="password" className="input" minLength={8} maxLength={128} placeholder="At least 8 characters" required value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
          </div>

          <div className="field">
            <label htmlFor="su-city">City</label>
            <select id="su-city" className="select" value={city} onChange={(e) => setCity(e.target.value)}>
              {CITIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>

          <div className="field">
            <label htmlFor="su-address">Delivery Address</label>
            <input id="su-address" className="input" maxLength={300} placeholder="e.g., 100 Feet Road, Indiranagar" value={address} onChange={(e) => setAddress(e.target.value)} />
          </div>

          <div className="field">
            <label htmlFor="su-diet">Dietary Preference</label>
            <select id="su-diet" className="select" value={diet} onChange={(e) => setDiet(e.target.value as UserDiet)}>
              <option value="veg">Vegetarian</option>
              <option value="jain">Jain</option>
              <option value="eggetarian">Eggetarian</option>
              <option value="nonveg">Non-Vegetarian</option>
            </select>
          </div>

          <div className="field">
            <label>Allergens to Exclude</label>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.4rem" }}>
              {ALLERGEN_OPTIONS.map((a) => (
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
          </div>

          {error && <div className="alert alert-error" role="alert">{error}</div>}

          <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
            {submitting ? <><Loader2 size={16} className="spin" /> Creating account...</> : "Sign up"}
          </button>
        </form>

        <p style={{ textAlign: "center", marginTop: "1rem", fontSize: "0.875rem", color: "var(--text-muted)" }}>
          Already have an account?{" "}
          <Link href="/login" style={{ color: "var(--brand)", fontWeight: 600 }}>Log in</Link>
        </p>
      </div>
    </main>
  );
}
