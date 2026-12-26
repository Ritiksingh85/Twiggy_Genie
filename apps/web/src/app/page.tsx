"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  MapPin,
  MessageSquareText,
  Mic,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useApp } from "../components/AppProvider";
import { RestaurantsCatalog } from "../components/RestaurantsCatalog";

const SLIDE_INTERVAL_MS = 6000;

interface HeroSlide {
  image: string;
  alt: string;
  eyebrow: (city: string) => string;
  eyebrowIcon: "pin" | "shield" | "mic" | "sparkles";
  titleStart: string;
  titleHighlight: string;
  subtitle: string;
  ctaLabel: string;
}

const HERO_SLIDES: HeroSlide[] = [
  {
    image: "/images/hero-feast.jpg",
    alt: "Fresh biryani, curries, pizza, fried chicken, and noodles spread",
    eyebrow: (city) => `Delivering in ${city}`,
    eyebrowIcon: "pin",
    titleStart: "Crave it. Search it.",
    titleHighlight: "Genie orders it.",
    subtitle:
      "Browse live menus from top open restaurants or ask Genie AI for a safe meal matched to your diet and allergens.",
    ctaLabel: "Ask Genie AI",
  },
  {
    image: "/images/cuisines/north-indian.jpg",
    alt: "Rich North Indian curries, garlic naan, and rice spread",
    eyebrow: () => "Diet & Allergen Safe",
    eyebrowIcon: "shield",
    titleStart: "Order smart, eat",
    titleHighlight: "without worry.",
    subtitle:
      "Strict backend checks for Veg, Jain, Egg, and tracked allergens on every search, cart update, and order preview.",
    ctaLabel: "Ask Genie AI",
  },
  {
    image: "/images/cuisines/street-food.jpg",
    alt: "Vibrant Indian street food and chaat platter",
    eyebrow: () => "Voice Ordering • Sarvam AI",
    eyebrowIcon: "mic",
    titleStart: "Just speak your",
    titleHighlight: "food craving.",
    subtitle:
      "Order by voice in Indian languages or English — Genie understands, finds matching dishes, and confirms aloud.",
    ctaLabel: "Try Voice Order",
  },
  {
    image: "/images/cuisines/chinese.jpg",
    alt: "Steaming Indo-Chinese dumplings, spring rolls, and chili dip",
    eyebrow: () => "Preview Before You Place",
    eyebrowIcon: "sparkles",
    titleStart: "Hot flavors, zero",
    titleHighlight: "surprise orders.",
    subtitle:
      "Every order requires an explicit confirmation from a live server-verified preview with real ETA and pricing.",
    ctaLabel: "Ask Genie AI",
  },
  {
    image: "/images/cuisines/desserts.jpg",
    alt: "Assorted Indian desserts including gulab jamun, rasmalai, and brownie",
    eyebrow: (city) => `Sweet Endings in ${city}`,
    eyebrowIcon: "sparkles",
    titleStart: "Save room for",
    titleHighlight: "something sweet.",
    subtitle:
      "From warm gulab jamun to chilled rasmalai — discover open dessert spots and track every order live.",
    ctaLabel: "Ask Genie AI",
  },
];

function EyebrowIcon({ kind }: { kind: HeroSlide["eyebrowIcon"] }) {
  if (kind === "shield") return <ShieldCheck size={13} />;
  if (kind === "mic") return <Mic size={13} />;
  if (kind === "sparkles") return <Sparkles size={13} />;
  return <MapPin size={13} />;
}

export default function HomePage() {
  const { user, guestCity } = useApp();
  const displayCity = user ? user.city : guestCity !== "all" ? guestCity : "India";
  const [activeIndex, setActiveIndex] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const timer = setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % HERO_SLIDES.length);
    }, SLIDE_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [paused]);

  const slide = HERO_SLIDES[activeIndex]!;
  const goPrev = () =>
    setActiveIndex((prev) => (prev - 1 + HERO_SLIDES.length) % HERO_SLIDES.length);
  const goNext = () => setActiveIndex((prev) => (prev + 1) % HERO_SLIDES.length);

  return (
    <>
      <div className="hero-banner-shell">
        <section
          className="hero-banner"
          aria-label="Twiggy Genie featured banner"
          aria-roledescription="carousel"
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
        >
          {HERO_SLIDES.map((item, idx) => (
            <img
              key={item.image}
              src={item.image}
              alt={idx === activeIndex ? item.alt : ""}
              aria-hidden={idx !== activeIndex}
              className={`hero-banner-img hero-slide-img ${idx === activeIndex ? "active" : ""}`}
            />
          ))}

          <div className="hero-banner-overlay" />

          <div key={activeIndex} className="hero-banner-content hero-slide-text">
            <span className="hero-banner-eyebrow">
              <EyebrowIcon kind={slide.eyebrowIcon} />
              {slide.eyebrow(displayCity)}
            </span>
            <h1 className="hero-banner-title">
              {slide.titleStart} <span>{slide.titleHighlight}</span>
            </h1>
            <p className="hero-banner-subtitle">{slide.subtitle}</p>
            <div className="hero-banner-actions">
              {user ? (
                <Link href="/chat" className="btn btn-primary">
                  {slide.eyebrowIcon === "mic" ? (
                    <Mic size={16} />
                  ) : (
                    <MessageSquareText size={16} />
                  )}
                  {slide.ctaLabel}
                </Link>
              ) : (
                <>
                  <Link href="/signup" className="btn btn-primary">
                    <Sparkles size={16} />
                    Get started
                  </Link>
                  <Link href="/login" className="btn hero-banner-ghost">
                    Log in
                  </Link>
                </>
              )}
            </div>
          </div>

          <button
            type="button"
            className="hero-nav-btn hero-nav-prev"
            onClick={goPrev}
            aria-label="Previous banner slide"
          >
            <ChevronLeft size={18} />
          </button>
          <button
            type="button"
            className="hero-nav-btn hero-nav-next"
            onClick={goNext}
            aria-label="Next banner slide"
          >
            <ChevronRight size={18} />
          </button>

          <div className="hero-dots" role="tablist" aria-label="Choose featured slide">
            {HERO_SLIDES.map((item, idx) => (
              <button
                key={item.image}
                type="button"
                role="tab"
                aria-selected={idx === activeIndex}
                aria-label={`Slide ${idx + 1}: ${item.titleStart} ${item.titleHighlight}`}
                className={`hero-dot ${idx === activeIndex ? "active" : ""}`}
                onClick={() => setActiveIndex(idx)}
              />
            ))}
          </div>
        </section>
      </div>

      <RestaurantsCatalog />
    </>
  );
}
