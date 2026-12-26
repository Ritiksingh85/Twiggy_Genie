export const AVERAGE_URBAN_SPEED_KMH = 24;
export const DISPATCH_HANDOVER_BUFFER_MINUTES = 5;
export const MIN_TRAVEL_MINUTES = 5;

export const CITY_REFERENCE_COORDS: Record<string, { lat: number; lng: number }> = {
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  chennai: { lat: 13.0827, lng: 80.2707 },
  delhi: { lat: 28.6139, lng: 77.209 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  pune: { lat: 18.5204, lng: 73.8567 },
};

export interface EtaCoordinates {
  lat: number;
  lng: number;
  basis: "user_coordinates" | "city_center_fallback";
}

export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function resolveDestinationCoords(params: {
  city: string;
  userLat?: number;
  userLng?: number;
  profileAddress?: { lat?: number; lng?: number };
}): EtaCoordinates | null {
  if (params.userLat !== undefined && params.userLng !== undefined) {
    return { lat: params.userLat, lng: params.userLng, basis: "user_coordinates" };
  }
  if (params.profileAddress?.lat !== undefined && params.profileAddress?.lng !== undefined) {
    return {
      lat: params.profileAddress.lat,
      lng: params.profileAddress.lng,
      basis: "user_coordinates",
    };
  }
  const ref = CITY_REFERENCE_COORDS[params.city.trim().toLowerCase()];
  if (ref) {
    return { lat: ref.lat, lng: ref.lng, basis: "city_center_fallback" };
  }
  return null;
}

export function calculateTravelEstimate(params: {
  restaurantLat: number;
  restaurantLng: number;
  restaurantCity: string;
  userLat?: number;
  userLng?: number;
  profileAddress?: { lat?: number; lng?: number };
}): {
  distanceKm: number;
  travelMinutes: number;
  basis: "user_coordinates" | "city_center_fallback" | "default_fallback";
} {
  const destination = resolveDestinationCoords({
    city: params.restaurantCity,
    userLat: params.userLat,
    userLng: params.userLng,
    profileAddress: params.profileAddress,
  });

  if (!destination) {
    return {
      distanceKm: 0,
      travelMinutes: 15,
      basis: "default_fallback",
    };
  }

  const distanceKm = Number(
    haversineDistanceKm(
      params.restaurantLat,
      params.restaurantLng,
      destination.lat,
      destination.lng,
    ).toFixed(2),
  );
  const travelMinutes = Math.max(
    MIN_TRAVEL_MINUTES,
    Math.ceil((distanceKm / AVERAGE_URBAN_SPEED_KMH) * 60) +
      DISPATCH_HANDOVER_BUFFER_MINUTES,
  );

  return {
    distanceKm,
    travelMinutes,
    basis: destination.basis,
  };
}

export function calculateDeliveryEtaMinutes(prepMinutes: number, travelMinutes: number): number {
  return prepMinutes + travelMinutes;
}
