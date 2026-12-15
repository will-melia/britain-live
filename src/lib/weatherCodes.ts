// WMO weather interpretation codes (Open-Meteo) -> small icon and words.
export function describeWeather(code: number, isDay: boolean): { icon: string; label: string } {
  if (code === 0) return isDay ? { icon: "☀️", label: "Clear" } : { icon: "🌙", label: "Clear" };
  if (code === 1) return isDay ? { icon: "🌤️", label: "Mostly clear" } : { icon: "🌙", label: "Mostly clear" };
  if (code === 2) return { icon: "⛅", label: "Partly cloudy" };
  if (code === 3) return { icon: "☁️", label: "Overcast" };
  if (code === 45 || code === 48) return { icon: "🌫️", label: "Fog" };
  if (code >= 51 && code <= 57) return { icon: "🌦️", label: "Drizzle" };
  if (code === 61 || code === 63 || code === 80 || code === 81) return { icon: "🌧️", label: "Rain" };
  if (code === 65 || code === 82 || (code >= 66 && code <= 67)) return { icon: "🌧️", label: "Heavy rain" };
  if (code >= 71 && code <= 77) return { icon: "🌨️", label: "Snow" };
  if (code === 85 || code === 86) return { icon: "🌨️", label: "Snow showers" };
  if (code >= 95) return { icon: "⛈️", label: "Thunderstorm" };
  return { icon: "☁️", label: "Cloudy" };
}
