// ---------- 1. CONSTANTS ----------
const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const KEYS = {
  saved: "weathernow-saved",
  last: "weathernow-last",
  unit: "weathernow-unit"
};

// ---------- 2. STORAGE HELPERS (safe against broken data) ----------
function readStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch (error) {
    console.warn(`Could not read "${key}" from storage`, error);
    return fallback;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.warn(`Could not save "${key}" to storage`, error);
  }
}

function isValidPlace(p) {
  return Boolean(p) && typeof p.name === "string" &&
    Number.isFinite(p.latitude) && Number.isFinite(p.longitude);
}

function normalizePlace(p) {
  return {
    name: p.name,
    country: typeof p.country === "string" ? p.country : "",
    latitude: p.latitude,
    longitude: p.longitude
  };
}

// ---------- 3. STATE (temperatures always stored in Celsius) ----------
let unit = readStorage(KEYS.unit, "C") === "F" ? "F" : "C";
let weatherData = null;
let currentPlace = null;

const storedCities = readStorage(KEYS.saved, []);
let savedCities = Array.isArray(storedCities)
  ? storedCities.filter(isValidPlace).map(normalizePlace)
  : [];

// ---------- 4. ELEMENTS ----------
const form = document.getElementById("city-form");
const cityInput = document.getElementById("city-input");
const searchBtn = document.getElementById("search-button");
const locationBtn = document.getElementById("location-button");
const saveBtn = document.getElementById("save-button");
const messageEl = document.getElementById("search-message");
const celsiusBtn = document.getElementById("celsius-button");
const fahrenheitBtn = document.getElementById("fahrenheit-button");
const forecastEl = document.getElementById("forecast-list");
const savedListEl = document.getElementById("saved-list");
const savedEmptyEl = document.getElementById("saved-empty");
const hourlySectionEl = document.getElementById("hourly-section");
const hourlyEl = document.getElementById("hourly-chart");

// ---------- 5. WEATHER CODE -> EMOJI / TEXT / THEME (Open-Meteo WMO codes) ----------
function describeWeather(code) {
  if (code === 0) return { emoji: "☀️", text: "Clear sky", theme: "sunny" };
  if (code === 1) return { emoji: "🌤️", text: "Mainly clear", theme: "sunny" };
  if (code === 2) return { emoji: "⛅", text: "Partly cloudy", theme: "cloudy" };
  if (code === 3) return { emoji: "☁️", text: "Overcast", theme: "cloudy" };
  if (code === 45 || code === 48) return { emoji: "🌫️", text: "Fog", theme: "cloudy" };
  if (code >= 51 && code <= 57) return { emoji: "🌦️", text: "Drizzle", theme: "rain" };
  if (code >= 61 && code <= 67) return { emoji: "🌧️", text: "Rain", theme: "rain" };
  if (code >= 71 && code <= 77) return { emoji: "❄️", text: "Snow", theme: "snow" };
  if (code >= 80 && code <= 82) return { emoji: "🌧️", text: "Rain showers", theme: "rain" };
  if (code === 85 || code === 86) return { emoji: "🌨️", text: "Snow showers", theme: "snow" };
  if (code >= 95 && code <= 99) return { emoji: "⛈️", text: "Thunderstorm", theme: "storm" };
  return { emoji: "🌡️", text: "Unknown", theme: "cloudy" };
}

function getWeatherEmoji(code) {
  return describeWeather(code).emoji;
}

// ---------- 6. GENERAL HELPERS ----------
function toFahrenheit(c) {
  return c * 9 / 5 + 32;
}

function convert(c) {
  return Math.round(unit === "C" ? c : toFahrenheit(c));
}

function formatTemp(c) {
  return `${convert(c)}°${unit}`;
}

function getDayName(dateString, index) {
  if (index === 0) return "Today";
  return new Date(dateString).toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" });
}

function displayName(place) {
  return place.country ? `${place.name}, ${place.country}` : place.name;
}

// Two places are the same city if their coordinates are within ~5 km
function sameCity(a, b) {
  return Math.abs(a.latitude - b.latitude) < 0.05 && Math.abs(a.longitude - b.longitude) < 0.05;
}

function isSaved(place) {
  return savedCities.some((city) => sameCity(city, place));
}

function showMessage(text, isError = false) {
  messageEl.textContent = text;
  messageEl.classList.toggle("error", isError);
}

function setLoading(isLoading) {
  searchBtn.disabled = isLoading;
  locationBtn.disabled = isLoading;
  if (isLoading) showMessage("Loading...");
}

// ---------- 7. API CALLS ----------
async function getCoordinates(city) {
  const url = `${GEOCODING_URL}?name=${encodeURIComponent(city)}&count=1&language=en&format=json`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Geocoding failed (${response.status})`);
  const data = await response.json();

  if (!data.results || data.results.length === 0) return null;

  const place = data.results[0];
  return normalizePlace({
    name: place.name,
    country: place.country || "",
    latitude: place.latitude,
    longitude: place.longitude
  });
}

async function getWeather(lat, lon) {
  const params = new URLSearchParams({
    latitude: lat,
    longitude: lon,
    current: "temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m",
    daily: "weather_code,temperature_2m_max,temperature_2m_min",
    hourly: "temperature_2m",
    timezone: "auto"
  });
  const response = await fetch(`${FORECAST_URL}?${params}`);
  if (!response.ok) throw new Error(`Weather request failed (${response.status})`);
  return response.json();
}

function toAppShape(place, api) {
  const daily = api.daily.time.map((date, i) => ({
    date,
    code: api.daily.weather_code[i],
    max: api.daily.temperature_2m_max[i],
    min: api.daily.temperature_2m_min[i]
  }));

  // Stretch goal: today's temperature every 3 hours
  const hourly = [];
  if (api.hourly && Array.isArray(api.hourly.time)) {
    const nowHour = Number(String(api.current.time).slice(11, 13));
    api.hourly.time.slice(0, 24).forEach((time, i) => {
      const hour = Number(String(time).slice(11, 13));
      if (hour % 3 === 0) {
        hourly.push({
          hour,
          temp: api.hourly.temperature_2m[i],
          isNow: hour === Math.floor(nowHour / 3) * 3
        });
      }
    });
  }

  return {
    current: {
      city: displayName(place),
      temp: api.current.temperature_2m,
      feels: api.current.apparent_temperature,
      code: api.current.weather_code,
      wind: Math.round(api.current.wind_speed_10m),
      humidity: Math.round(api.current.relative_humidity_2m)
    },
    daily,
    hourly
  };
}

// ---------- 8. RENDER ----------
function renderCurrent(c) {
  const info = describeWeather(c.code);
  document.getElementById("current-heading").textContent = c.city;
  document.getElementById("condition").textContent = info.text;
  document.getElementById("current-icon").textContent = info.emoji;
  document.getElementById("temperature").textContent = convert(c.temp);
  document.getElementById("current-unit").textContent = `°${unit}`;
  document.getElementById("feels-like").textContent = formatTemp(c.feels);
  document.getElementById("wind").textContent = `${c.wind} km/h`;
  document.getElementById("humidity").textContent = `${c.humidity}%`;
  document.getElementById("unit-label").textContent = unit === "C" ? "Celsius" : "Fahrenheit";
  document.body.dataset.theme = info.theme;
}

function renderForecast(days) {
  forecastEl.innerHTML = days.map((day, i) => `
    <article class="forecast-card">
      <span class="forecast-day">${getDayName(day.date, i)}</span>
      <span class="forecast-icon" aria-hidden="true">${getWeatherEmoji(day.code)}</span>
      <span class="forecast-max">${formatTemp(day.max)}</span>
      <span class="forecast-min">${formatTemp(day.min)}</span>
    </article>
  `).join("");
}

function formatHour(hour) {
  return `${hour % 12 || 12}${hour < 12 ? "am" : "pm"}`;
}

// Simple CSS bar chart: bar heights are scaled between the day's lowest and highest temperature
function renderHourly(points) {
  hourlyEl.replaceChildren();
  hourlySectionEl.hidden = points.length === 0;
  if (points.length === 0) return;

  const temps = points.map((p) => p.temp);
  const min = Math.min(...temps);
  const max = Math.max(...temps);
  const range = max - min || 1;

  points.forEach((p) => {
    const item = document.createElement("li");
    item.className = p.isNow ? "hourly-item now" : "hourly-item";

    const temp = document.createElement("span");
    temp.className = "hourly-temp";
    temp.textContent = `${convert(p.temp)}°`;

    const track = document.createElement("span");
    track.className = "hourly-track";
    const bar = document.createElement("span");
    bar.className = "hourly-bar";
    bar.style.setProperty("--bar-height", `${25 + ((p.temp - min) / range) * 75}%`);
    track.append(bar);

    const label = document.createElement("span");
    label.className = "hourly-hour";
    label.textContent = formatHour(p.hour);

    item.append(temp, track, label);
    hourlyEl.append(item);
  });
}

function updateUnitButtons() {
  celsiusBtn.classList.toggle("active", unit === "C");
  fahrenheitBtn.classList.toggle("active", unit === "F");
  celsiusBtn.setAttribute("aria-pressed", String(unit === "C"));
  fahrenheitBtn.setAttribute("aria-pressed", String(unit === "F"));
}

function render() {
  updateUnitButtons();
  if (!weatherData) return;
  renderCurrent(weatherData.current);
  renderForecast(weatherData.daily);
  renderHourly(weatherData.hourly);
}

// Chips are built with DOM methods (not innerHTML) so city names are always treated as plain text
function renderSaved() {
  savedListEl.replaceChildren();
  savedEmptyEl.hidden = savedCities.length > 0;

  savedCities.forEach((place, index) => {
    const item = document.createElement("li");
    item.className = "saved-item";

    const loadBtn = document.createElement("button");
    loadBtn.type = "button";
    loadBtn.className = "chip";
    loadBtn.textContent = displayName(place);
    loadBtn.setAttribute("aria-label", `Load weather for ${displayName(place)}`);
    if (currentPlace && sameCity(place, currentPlace)) {
      loadBtn.setAttribute("aria-current", "true");
    }
    loadBtn.addEventListener("click", () => loadPlace(place));

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "chip-remove";
    removeBtn.textContent = "×";
    removeBtn.setAttribute("aria-label", `Remove ${displayName(place)} from saved cities`);
    removeBtn.addEventListener("click", () => removeCity(index));

    item.append(loadBtn, removeBtn);
    savedListEl.append(item);
  });
}

function updateSaveButton() {
  const alreadySaved = Boolean(currentPlace) && isSaved(currentPlace);
  saveBtn.disabled = !currentPlace || alreadySaved;
  saveBtn.textContent = alreadySaved ? "★ Saved" : "☆ Save city";
}

// ---------- 9. SAVED CITIES ----------
function saveCurrentCity() {
  if (!currentPlace) return;
  if (isSaved(currentPlace)) {
    showMessage(`${displayName(currentPlace)} is already saved.`);
    return;
  }
  savedCities.push(normalizePlace(currentPlace));
  writeStorage(KEYS.saved, savedCities);
  renderSaved();
  updateSaveButton();
  showMessage(`${displayName(currentPlace)} saved.`);
}

function removeCity(index) {
  const [removed] = savedCities.splice(index, 1);
  writeStorage(KEYS.saved, savedCities);
  renderSaved();
  updateSaveButton();
  showMessage(`${displayName(removed)} removed.`);
}

// ---------- 10. MAIN FLOWS ----------
async function loadWeatherFor(place) {
  const api = await getWeather(place.latitude, place.longitude);
  weatherData = toAppShape(place, api);
  currentPlace = normalizePlace(place);
  writeStorage(KEYS.last, currentPlace);
  cityInput.value = place.name;
  render();
  renderSaved();
  updateSaveButton();
  showMessage("");
}

// Load weather straight from known coordinates (saved chip, last city, location)
async function loadPlace(place) {
  setLoading(true);
  try {
    await loadWeatherFor(place);
  } catch (error) {
    console.error(error);
    showMessage("Network error. Check your internet connection and try again.", true);
  } finally {
    setLoading(false);
  }
}

async function searchCity(city) {
  setLoading(true);
  try {
    const place = await getCoordinates(city);
    if (!place) {
      showMessage("City not found. Check the spelling and try again.", true);
      return;
    }
    await loadWeatherFor(place);
  } catch (error) {
    console.error(error);
    showMessage("Network error. Check your internet connection and try again.", true);
  } finally {
    setLoading(false);
  }
}

function useMyLocation() {
  if (!navigator.geolocation) {
    showMessage("Your browser does not support location.", true);
    return;
  }
  setLoading(true);
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      loadPlace({
        name: "Your location",
        country: "",
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude
      });
    },
    () => {
      setLoading(false);
      showMessage("Location permission denied. Search for a city instead.", true);
    }
  );
}

// ---------- 11. EVENTS ----------
form.addEventListener("submit", (event) => {
  event.preventDefault();
  const city = cityInput.value.trim();
  if (!city) {
    showMessage("Please enter a city name.", true);
    return;
  }
  searchCity(city);
});

function setUnit(newUnit) {
  unit = newUnit;
  writeStorage(KEYS.unit, unit);
  render();
}

celsiusBtn.addEventListener("click", () => setUnit("C"));
fahrenheitBtn.addEventListener("click", () => setUnit("F"));
locationBtn.addEventListener("click", useMyLocation);
saveBtn.addEventListener("click", saveCurrentCity);

// ---------- 12. START: reopen where the user left off ----------
updateUnitButtons();
renderSaved();
updateSaveButton();

const lastPlace = readStorage(KEYS.last, null);
if (isValidPlace(lastPlace)) {
  loadPlace(normalizePlace(lastPlace));
} else {
  searchCity(cityInput.value.trim() || "Chennai");
}
