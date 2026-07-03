import {
  waitForEvenAppBridge,
  CreateStartUpPageContainer,
  TextContainerProperty,
  RebuildPageContainer,
  OsEventTypeList,
  AppLocationAccuracy,
} from '@evenrealities/even_hub_sdk';
import type { AppLocation, EvenAppBridge } from '@evenrealities/even_hub_sdk';
import { fetchDepartures } from './api';
import type { Departure } from './api';

// ─── Constants & State ────────────────────────────────────────────────────────
const STOP_NAME_CONTAINER_ID = 10;
const LINES_LIST_CONTAINER_ID = 11;
const DESTS_LIST_CONTAINER_ID = 12;
const TIMES_LIST_CONTAINER_ID = 13;
const SEP_LINE_1_CONTAINER_ID = 14;
const SEP_LINE_2_CONTAINER_ID = 15;
const LAST_LOCATION_CACHE_KEY = 'last-app-location';
const LOCATION_CACHE_MAX_AGE_MS = 5 * 60 * 1000;
const LOCATION_OPTIONS = {
  accuracy: AppLocationAccuracy.High,
  timeoutMs: 9000,
  distanceFilter: 20,
  intervalMs: 30000,
};

interface StationPreset {
  name: string;
  lat: number;
  lon: number;
  id: string;
}

interface LocationFix {
  lat: number;
  lon: number;
  accuracy?: number;
  timestamp?: number;
  source: 'even-app' | 'cached' | 'browser-dev';
}

const STATION_PRESETS: StationPreset[] = [
  { name: 'Marktplatz (Kaiserstraße U)', lat: 49.00940, lon: 8.40380, id: 'de:08212:1003' },
  { name: 'Karlsruhe Hauptbahnhof', lat: 48.99335, lon: 8.40104, id: 'de:08212:90' },
  { name: 'Durlacher Tor / KIT-Campus Süd', lat: 49.00760, lon: 8.42550, id: 'de:08212:1012' },
  { name: 'Europaplatz (Postgalerie)', lat: 49.00940, lon: 8.39420, id: 'de:08212:37' },
  { name: 'Ettlinger Tor / Staatstheater', lat: 49.00160, lon: 8.40240, id: 'de:08212:71' },
  { name: 'Sophienstraße', lat: 49.00761, lon: 8.37917, id: 'de:08212:602' },
  { name: 'Oberreut Badeniaplatz', lat: 48.982285, lon: 8.368283, id: 'de:08212:611' },
  { name: 'Karlstor/Bundesgerichtshof', lat: 49.00536, lon: 8.39490, id: 'de:08212:61' },
  { name: 'Mühlburger Tor', lat: 49.01071, lon: 8.38425, id: 'de:08212:39' },
];

let gpsAutoMode = true;
let checkedPresets: number[] = [0, 1, 2, 3, 4, 5, 6, 7, 8]; // Checked by default
let manualSelectedIndex = 0; // Default is Marktplatz

// Runtime States
let currentView: 'departures' | 'selector' = 'departures';
let selectorSelectedIndex = 0;
let sessionStopOverride: StationPreset | null = null;
let selectionTimeout: any = null;

let currentStop: { id: string; name: string; distance: number; latitude: number; longitude: number } | null = null;
let currentDepartures: Departure[] = [];
let lastQueryTime: Date = new Date();
let latestAppLocation: LocationFix | null = null;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function normalizeAppLocation(location: AppLocation | null, source: LocationFix['source']): LocationFix | null {
  if (!location || !Number.isFinite(location.latitude) || !Number.isFinite(location.longitude)) {
    return null;
  }

  return {
    lat: location.latitude,
    lon: location.longitude,
    accuracy: location.accuracy,
    timestamp: location.timestamp || Date.now(),
    source,
  };
}

async function saveLocationCache(bridge: EvenAppBridge, location: LocationFix): Promise<void> {
  latestAppLocation = location;
  try {
    await bridge.setLocalStorage(LAST_LOCATION_CACHE_KEY, JSON.stringify(location));
  } catch (err) {
    console.warn('[KVV] Failed to save location cache:', err);
  }
}

async function readLocationCache(bridge: EvenAppBridge): Promise<LocationFix | null> {
  if (latestAppLocation && Date.now() - (latestAppLocation.timestamp || 0) <= LOCATION_CACHE_MAX_AGE_MS) {
    return { ...latestAppLocation, source: 'cached' };
  }

  try {
    const raw = await bridge.getLocalStorage(LAST_LOCATION_CACHE_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as LocationFix;
    if (!Number.isFinite(parsed.lat) || !Number.isFinite(parsed.lon)) return null;
    if (!parsed.timestamp || Date.now() - parsed.timestamp > LOCATION_CACHE_MAX_AGE_MS) return null;

    latestAppLocation = parsed;
    return { ...parsed, source: 'cached' };
  } catch (err) {
    console.warn('[KVV] Failed to read location cache:', err);
    return null;
  }
}

function waitForAppLocationUpdate(bridge: EvenAppBridge, timeoutMs: number): Promise<LocationFix | null> {
  return new Promise((resolve) => {
    let unsubscribe: (() => void) | null = null;
    const timeout = window.setTimeout(() => {
      if (unsubscribe) unsubscribe();
      resolve(null);
    }, timeoutMs);

    unsubscribe = bridge.onAppLocationChanged((location) => {
      const normalized = normalizeAppLocation(location, 'even-app');
      if (!normalized) return;

      window.clearTimeout(timeout);
      if (unsubscribe) unsubscribe();
      resolve(normalized);
    });
  });
}

async function getBrowserDevLocation(): Promise<LocationFix | null> {
  if (!import.meta.env.DEV || !navigator.geolocation) return null;

  const position = await new Promise<GeolocationPosition>((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: true,
      timeout: 8000,
      maximumAge: 0,
    });
  });

  return {
    lat: position.coords.latitude,
    lon: position.coords.longitude,
    accuracy: position.coords.accuracy,
    timestamp: position.timestamp || Date.now(),
    source: 'browser-dev',
  };
}

async function acquireLocation(bridge: EvenAppBridge): Promise<LocationFix> {
  try {
    const immediate = normalizeAppLocation(await bridge.getAppLocation(LOCATION_OPTIONS), 'even-app');
    if (immediate) {
      await saveLocationCache(bridge, immediate);
      return immediate;
    }
  } catch (err) {
    console.warn('[KVV] getAppLocation failed:', err);
  }

  try {
    await bridge.startAppLocationUpdates(LOCATION_OPTIONS);
    const streamed = await waitForAppLocationUpdate(bridge, 9000);
    if (streamed) {
      await saveLocationCache(bridge, streamed);
      return streamed;
    }
  } catch (err) {
    console.warn('[KVV] startAppLocationUpdates failed:', err);
  }

  const cached = await readLocationCache(bridge);
  if (cached) return cached;

  const devLocation = await getBrowserDevLocation();
  if (devLocation) return devLocation;

  throw new Error('Location unavailable. Please check the Even app location permission.');
}

// Haversine formula to compute distance in meters between two GPS coordinates
function calculateDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const p = 0.017453292519943295; // Math.PI / 180
  const c = Math.cos;
  const a = 0.5 - c((lat2 - lat1) * p)/2 + 
            c(lat1 * p) * c(lat2 * p) * 
            (1 - c((lon2 - lon1) * p))/2;
  return 12742000 * Math.asin(Math.sqrt(a)); // returns distance in meters
}

// Helper to format stop name and current time on the same header line
function formatHeaderLine(title: string, time: string): string {
  const titleClean = title.substring(0, 22);
  // Estimate spaces to push the time to the right edge (580px width).
  // 1 char ≈ 3 spaces in proportional font. Target total space-width equivalent is ~140.
  const spaces = Math.max(1, 140 - (titleClean.length + time.length) * 3);
  return `${titleClean}${' '.repeat(spaces)}${time}`;
}

// Clean and shorten transit direction/destination names to prevent wrapping
function cleanDirection(direction: string): string {
  let d = direction;
  // Remove "via ..." or "über ..." route details
  d = d.split(/\s+(?:über|via)\s+/i)[0];
  // Replace Karlsruhe with KA
  d = d.replace(/Karlsruhe\s+/gi, 'KA ');
  d = d.replace(/\(U\)/g, '');
  // Shorten common transit name patterns
  d = d.replace(/Hauptbahnhof/gi, 'Hbf');
  d = d.replace(/Bahnhof/gi, 'Bf');
  d = d.replace(/Marktplatz/gi, 'Marktpl.');
  d = d.replace(/Rheinstetten/gi, 'Rheinst.');
  d = d.replace(/Knielingen/gi, 'Kniel.');
  d = d.replace(/Waldstadt/gi, 'Waldst.');
  d = d.replace(/Durlacher Tor/gi, 'Durl. Tor');
  d = d.replace(/Europaplatz/gi, 'Europapl.');
  d = d.replace(/Sophienstraße/gi, 'Sophienstr.');
  d = d.replace(/\(Umleitung\)/gi, 'Uml');
  d = d.replace(/Umleitung/gi, 'Uml');
  return d.trim();
}

// ─── Glasses Rendering ────────────────────────────────────────────────────────

// Render a simple full-screen loading or message container
async function renderMessage(bridge: EvenAppBridge, title: string, subtitle: string): Promise<void> {
  const textContent = `${title}\n\n${subtitle}`;
  
  const msgContainer = new TextContainerProperty({
    xPosition: 20,
    yPosition: 40,
    width: 536,
    height: 208,
    borderWidth: 0,
    paddingLength: 8,
    containerID: STOP_NAME_CONTAINER_ID,
    containerName: 'status_message',
    content: textContent,
    isEventCapture: 1, // Capture touchpad input
  });

  const startup = new CreateStartUpPageContainer({
    containerTotalNum: 1,
    textObject: [msgContainer],
  });

  const result = await bridge.createStartUpPageContainer(startup);
  if (result !== 0) {
    await bridge.rebuildPageContainer(new RebuildPageContainer({
      containerTotalNum: 1,
      textObject: [msgContainer],
    }));
  }
}

// Render the stop departures list layout on the glasses
async function renderDepartures(bridge: EvenAppBridge): Promise<void> {
  if (!currentStop) return;

  const stopTitle = `${currentStop.name}`;
  const stopDist = currentStop.distance > 0 
    ? `${currentStop.distance}m away` 
    : (sessionStopOverride ? 'Session Override' : 'Manual Override');
  const currentTimeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  const titleLine = formatHeaderLine(stopTitle, currentTimeStr);
  const headerContent = `${titleLine}\n${stopDist}`;

  // Stop Name & Time container
  const stopNameContainer = new TextContainerProperty({
    xPosition: 20,
    yPosition: 10,
    width: 580,
    height: 54,
    borderWidth: 0,
    paddingLength: 0,
    containerID: STOP_NAME_CONTAINER_ID,
    containerName: 'stop_name',
    content: headerContent,
    isEventCapture: 0,
  });

  // Columns Data (limit to top 5 departures)
  const displayDeps = currentDepartures.slice(0, 5);
  const hasDeps = displayDeps.length > 0;
  
  const sepLines = '──';
  const sepDests = '────────────────';
  const sepTimes = '────';

  let linesContent = '';
  let destsContent = 'No upcoming departures';
  let timesContent = '';

  if (hasDeps) {
    linesContent = displayDeps.map(d => d.lineName.trim()).join(`\n${sepLines}\n`);
    
    destsContent = displayDeps.map(d => {
      const cleaned = cleanDirection(d.direction);
      return cleaned.substring(0, 14); 
    }).join(`\n${sepDests}\n`);

    timesContent = displayDeps.map(d => {
      const targetTime = d.estimatedTime || d.plannedTime;
      const diffMs = targetTime.getTime() - lastQueryTime.getTime();
      const diffMins = Math.max(0, Math.floor(diffMs / 60000));

      if (d.isCancelled) {
        return 'Cancel';
      } else if (diffMins === 0) {
        return 'now';
      } else {
        return `${diffMins}m`;
      }
    }).join(`\n${sepTimes}\n`);
  }

  // Text 1: Lines column (left)
  const linesContainer = new TextContainerProperty({
    xPosition: 20,
    yPosition: 70,
    width: 70,
    height: 230,
    borderWidth: 0,
    paddingLength: 0,
    containerID: LINES_LIST_CONTAINER_ID,
    containerName: 'lines_col',
    content: linesContent,
    isEventCapture: 0,
  });

  // Vertical Separator 1
  const sepLineContent = hasDeps ? Array(displayDeps.length * 2 - 1).fill('│').join('\n') : '';

  const sepLine1 = new TextContainerProperty({
    xPosition: 90,
    yPosition: 70,
    width: 10,
    height: 0,
    borderWidth: 0,
    borderColor: 15,
    paddingLength: 0,
    containerID: SEP_LINE_1_CONTAINER_ID,
    containerName: 'sep_line_1',
    content: sepLineContent,
    isEventCapture: 0,
  });

  // Text 2: Destinations column (center)
  const destsContainer = new TextContainerProperty({
    xPosition: 100,
    yPosition: 70,
    width: 340,
    height: 230,
    borderWidth: 0,
    paddingLength: 0,
    containerID: DESTS_LIST_CONTAINER_ID,
    containerName: 'dests_col',
    content: destsContent,
    isEventCapture: 1, 
  });

  // Vertical Separator 2
  const sepLine2 = new TextContainerProperty({
    xPosition: 440,
    yPosition: 70,
    width: 10,
    height: 0,
    borderWidth: 0,
    borderColor: 15,
    paddingLength: 0,
    containerID: SEP_LINE_2_CONTAINER_ID,
    containerName: 'sep_line_2',
    content: sepLineContent,
    isEventCapture: 0,
  });

  // Text 3: Times column (right)
  const timesContainer = new TextContainerProperty({
    xPosition: 450,
    yPosition: 70,
    width: 150, 
    height: 230,
    borderWidth: 0,
    paddingLength: 0,
    containerID: TIMES_LIST_CONTAINER_ID,
    containerName: 'times_col',
    content: timesContent,
    isEventCapture: 0,
  });

  const startup = new CreateStartUpPageContainer({
    containerTotalNum: 6,
    textObject: [stopNameContainer, linesContainer, sepLine1, destsContainer, sepLine2, timesContainer],
    listObject: [],
  });
  
  const result = await bridge.createStartUpPageContainer(startup);
  if (result !== 0) {
    console.warn('[KVV] createStartUpPageContainer failed, rebuilding page instead...');
    await bridge.rebuildPageContainer(new RebuildPageContainer({
      containerTotalNum: 6,
      textObject: [stopNameContainer, linesContainer, sepLine1, destsContainer, sepLine2, timesContainer],
      listObject: [],
    }));
  }
}

// Render the station selector menu on the glasses
async function renderSelector(bridge: EvenAppBridge): Promise<void> {
  const checkedList = checkedPresets.map(idx => STATION_PRESETS[idx]).filter(Boolean);
  if (checkedList.length === 0) {
    await renderMessage(bridge, 'No Presets', 'Please check stations on phone.');
    return;
  }

  // Bounds safety check
  if (selectorSelectedIndex >= checkedList.length) {
    selectorSelectedIndex = 0;
  }

  // Create sliding scroll window of 5 items
  let start = Math.max(0, selectorSelectedIndex - 2);
  let end = Math.min(checkedList.length, start + 5);
  if (end - start < 5) {
    start = Math.max(0, end - 5);
  }
  const visibleList = checkedList.slice(start, end);
  const body = visibleList.map((preset, idx) => {
    const actualIdx = start + idx;
    const prefix = actualIdx === selectorSelectedIndex ? '▶ ' : '  ';
    return `${prefix}${preset.name.substring(0, 22)}`;
  }).join('\n');

  const titleContainer = new TextContainerProperty({
    xPosition: 20,
    yPosition: 20,
    width: 580,
    height: 54,
    borderWidth: 0,
    paddingLength: 0,
    containerID: STOP_NAME_CONTAINER_ID,
    containerName: 'selector_title',
    content: 'SELECT STATION\n────────────────',
    isEventCapture: 0,
  });

  const listContainer = new TextContainerProperty({
    xPosition: 20,
    yPosition: 80,
    width: 580,
    height: 180,
    borderWidth: 0,
    paddingLength: 0,
    containerID: LINES_LIST_CONTAINER_ID,
    containerName: 'selector_list',
    content: body,
    isEventCapture: 1, 
  });

  const startup = new CreateStartUpPageContainer({
    containerTotalNum: 2,
    textObject: [titleContainer, listContainer],
    listObject: [],
  });

  const result = await bridge.createStartUpPageContainer(startup);
  if (result !== 0) {
    console.warn('[KVV] createStartUpPageContainer failed in selector, rebuilding...');
    await bridge.rebuildPageContainer(new RebuildPageContainer({
      containerTotalNum: 2,
      textObject: [titleContainer, listContainer],
      listObject: [],
    }));
  }
}

// ─── UI Rendering & State Management ──────────────────────────────────────────

async function renderPresetsList(bridge?: EvenAppBridge) {
  const container = document.getElementById('station-presets-list');
  if (!container) return;

  container.innerHTML = STATION_PRESETS.map((preset, index) => {
    const isChecked = checkedPresets.includes(index);
    
    let isHighlighted = false;
    let badgeHtml = '';

    if (sessionStopOverride) {
      if (sessionStopOverride.id === preset.id) {
        isHighlighted = true;
        badgeHtml = '<span style="font-size: 10px; font-weight: 700; text-transform: uppercase; color: #00FF66; background: rgba(0,255,102,0.15); border: 1px solid rgba(0,255,102,0.3); padding: 2px 6px; border-radius: 4px;">Glasses Override</span>';
      }
    } else if (gpsAutoMode) {
      if (currentStop && currentStop.id === preset.id) {
        isHighlighted = true;
        badgeHtml = '<span style="font-size: 10px; font-weight: 700; text-transform: uppercase; color: #00FF66; background: rgba(0,255,102,0.15); border: 1px solid rgba(0,255,102,0.3); padding: 2px 6px; border-radius: 4px;">Closest</span>';
      }
    } else {
      if (manualSelectedIndex === index) {
        isHighlighted = true;
        badgeHtml = '<span style="font-size: 10px; font-weight: 700; text-transform: uppercase; color: #00FF66; background: rgba(0,255,102,0.1); border: 1px solid rgba(0,255,102,0.2); padding: 2px 6px; border-radius: 4px;">Manual</span>';
      }
    }

    return `
      <div class="preset-item" data-index="${index}" style="display: flex; align-items: center; justify-content: space-between; padding: 10px; border-radius: 8px; background: ${isHighlighted ? 'rgba(0, 255, 102, 0.08)' : 'rgba(255,255,255,0.01)'}; border: 1px solid ${isHighlighted ? 'rgba(0, 255, 102, 0.3)' : 'rgba(255,255,255,0.05)'}; cursor: pointer; transition: all 0.2s;">
        <label style="display: flex; align-items: center; gap: 10px; flex: 1; cursor: pointer; user-select: none; margin: 0;">
          <input type="checkbox" class="preset-checkbox" data-index="${index}" ${isChecked ? 'checked' : ''} style="width: 18px; height: 18px; accent-color: #00FF66; cursor: pointer; margin: 0;" />
          <span class="preset-name" style="font-size: 14px; font-weight: 500; color: ${isHighlighted ? '#00FF66' : '#e2e8f0'}; flex: 1; padding: 4px 0;">${preset.name}</span>
        </label>
        ${badgeHtml}
      </div>
    `;
  }).join('');

  // Setup click handler for checking/unchecking checkboxes
  const checkboxes = container.querySelectorAll('.preset-checkbox');
  checkboxes.forEach((cb) => {
    cb.addEventListener('click', (e) => {
      e.stopPropagation(); // prevent triggering manual selection
    });
    
    cb.addEventListener('change', async (e: any) => {
      const idx = parseInt(e.target.getAttribute('data-index') || '0');
      if (e.target.checked) {
        if (!checkedPresets.includes(idx)) {
          checkedPresets.push(idx);
        }
      } else {
        checkedPresets = checkedPresets.filter(i => i !== idx);
      }
      
      try {
        const activeBridge = bridge || await waitForEvenAppBridge();
        await activeBridge.setLocalStorage('checked-presets', JSON.stringify(checkedPresets));
        
        // Re-render preset list to reflect state changes immediately
        await renderPresetsList(activeBridge);

        if (gpsAutoMode) {
          await refreshDeparturesFlow(activeBridge);
        }
      } catch (err) {
        console.warn('Failed to save checked presets state:', err);
      }
    });
  });

  // Setup click handler for row (to trigger manual override)
  const items = container.querySelectorAll('.preset-item');
  items.forEach((item) => {
    item.addEventListener('click', async (e: any) => {
      // Ignore click if it originated from the checkbox
      if (e.target.className === 'preset-checkbox') return;
      
      const idx = parseInt(item.getAttribute('data-index') || '0');
      
      gpsAutoMode = false;
      manualSelectedIndex = idx;
      sessionStopOverride = null; // Clear glasses session override on phone manual select
      
      // Update GPS Auto toggle switch
      const toggle = document.getElementById('gps-auto-toggle') as HTMLInputElement;
      if (toggle) toggle.checked = false;

      const activeBridge = bridge || await waitForEvenAppBridge();
      
      try {
        await activeBridge.setLocalStorage('gps-auto-mode', 'false');
        await activeBridge.setLocalStorage('manual-selected-index', idx.toString());
      } catch (err) {
        console.warn('Failed to save manual selection preferences:', err);
      }

      await renderPresetsList(activeBridge);
      await refreshDeparturesFlow(activeBridge);
    });
  });
}

function updatePhoneUI(status: string, details?: { coords?: string; accuracy?: string; stop?: string; departures?: string }) {
  const statusEl = document.getElementById('status-val');
  if (statusEl) statusEl.innerText = status;

  if (details?.coords) {
    const coordsEl = document.getElementById('coords-val');
    if (coordsEl) coordsEl.innerText = details.coords;
  }
  
  if (details?.accuracy) {
    const accEl = document.getElementById('accuracy-val');
    if (accEl) accEl.innerText = details.accuracy;
  }

  if (details?.stop) {
    const stopEl = document.getElementById('station-val');
    if (stopEl) stopEl.innerHTML = details.stop;
  }

  if (details?.departures) {
    const depsEl = document.getElementById('departures-list');
    if (depsEl) depsEl.innerHTML = details.departures;
  }
}

// ─── Core Logic ───────────────────────────────────────────────────────────────

async function refreshDeparturesFlow(bridge: EvenAppBridge): Promise<void> {
  updatePhoneUI('Locating...');
  await renderMessage(bridge, 'KVV Departures', 'Updating location...');

  let lat = 0;
  let lon = 0;
  let accuracyStr = 'Override (Preset)';
  let locationAcquired = false;
  let targetPreset: StationPreset | null = null;

  if (sessionStopOverride) {
    // 1. Temporary glasses session override
    targetPreset = sessionStopOverride;
    currentStop = {
      id: targetPreset.id,
      name: targetPreset.name,
      distance: 0,
      latitude: targetPreset.lat,
      longitude: targetPreset.lon,
    };
    locationAcquired = true;
    updatePhoneUI('Session Override', { 
      coords: `${targetPreset.lat.toFixed(5)}, ${targetPreset.lon.toFixed(5)}`, 
      accuracy: 'Glasses Selection' 
    });
  } else if (gpsAutoMode) {
    // 2. GPS Auto Mode via Even App host location. Avoid navigator.geolocation here,
    // because iOS treats the local WebView URL as a separate website permission.
    try {
      const location = await acquireLocation(bridge);
      lat = location.lat;
      lon = location.lon;
      accuracyStr = location.accuracy
        ? `Accuracy: ±${Math.round(location.accuracy)}m`
        : 'Accuracy: Host Location';
      locationAcquired = true;
      
      const coordsStr = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
      const locationStatus = location.source === 'cached' ? 'Cached Location' : 'Location Acquired';
      updatePhoneUI(locationStatus, { coords: coordsStr, accuracy: accuracyStr });
    } catch (error: any) {
      console.error('[KVV] Geolocation error:', error);
      const errText = error.message || 'Location permission denied or timeout.';
      updatePhoneUI('Error', { 
        coords: 'Failed to acquire location', 
        accuracy: 'Error',
        stop: `<div class="empty-state" style="color: #e53e3e;">GPS Error: ${errText}</div>` 
      });
      await renderMessage(bridge, 'GPS Error', errText);
      return;
    }
    
    // Find the closest checked preset stop
    if (locationAcquired) {
      const checkedPresetsList = checkedPresets.map(idx => STATION_PRESETS[idx]).filter(Boolean);
      if (checkedPresetsList.length === 0) {
        updatePhoneUI('No Presets Checked');
        const errHtml = '<div class="empty-state" style="color: #e53e3e;">Please check at least one station.</div>';
        updatePhoneUI('Error', { stop: errHtml });
        await renderMessage(bridge, 'GPS Error', 'Please check at least one station.');
        return;
      }
      
      let minDistance = Infinity;
      for (const preset of checkedPresetsList) {
        const dist = calculateDistance(lat, lon, preset.lat, preset.lon);
        if (dist < minDistance) {
          minDistance = dist;
          targetPreset = preset;
        }
      }
      
      if (targetPreset) {
        currentStop = {
          id: targetPreset.id,
          name: targetPreset.name,
          distance: Math.round(minDistance),
          latitude: targetPreset.lat,
          longitude: targetPreset.lon,
        };
      }
    }
  } else {
    // 3. Manual Preset Override Mode
    targetPreset = STATION_PRESETS[manualSelectedIndex];
    if (targetPreset) {
      currentStop = {
        id: targetPreset.id,
        name: targetPreset.name,
        distance: 0,
        latitude: targetPreset.lat,
        longitude: targetPreset.lon,
      };
      locationAcquired = true;
      updatePhoneUI('Manual Override', { 
        coords: `${targetPreset.lat.toFixed(5)}, ${targetPreset.lon.toFixed(5)}`, 
        accuracy: 'Preset Selection' 
      });
    }
  }

  // Step 2: Fetch Departures
  if (locationAcquired && currentStop) {
    try {
      const stopHtml = `
        <div class="station-name">${currentStop.name}</div>
        <div class="station-dist">${currentStop.distance > 0 ? `Distance: ${currentStop.distance} meters` : (sessionStopOverride ? 'Session Override' : 'Manual Override')}</div>
      `;
      updatePhoneUI('Fetching Departures...', { stop: stopHtml });
      await renderMessage(bridge, currentStop.name, 'Fetching departures...');

      const response = await fetchDepartures(currentStop.id);
      currentDepartures = response.departures;
      lastQueryTime = response.serverTime;
      
      currentDepartures.sort((a, b) => {
        const timeA = a.estimatedTime || a.plannedTime;
        const timeB = b.estimatedTime || b.plannedTime;
        return timeA.getTime() - timeB.getTime();
      });
      
      let departuresHtml = '';
      if (currentDepartures.length === 0) {
        departuresHtml = '<div class="empty-state">No upcoming departures</div>';
      } else {
        currentDepartures.forEach((dep) => {
          const targetTime = dep.estimatedTime || dep.plannedTime;
          const diffMs = targetTime.getTime() - lastQueryTime.getTime();
          const diffMins = Math.max(0, Math.floor(diffMs / 60000));

          const timeClass = dep.isCancelled ? '' : 'dep-live-time';
          let displayTime = '';
          if (dep.isCancelled) {
            displayTime = 'Cancelled';
          } else if (diffMins === 0) {
            displayTime = 'now';
          } else {
            displayTime = `${diffMins} min`;
          }

          departuresHtml += `
            <div class="departure-item">
              <span class="dep-route">${dep.lineName}</span>
              <div class="dep-details">
                <span class="dep-dest">${dep.direction}</span>
              </div>
              <span class="dep-time ${timeClass}">${displayTime}</span>
            </div>
          `;
        });
      }

      updatePhoneUI('Updated', { departures: departuresHtml });
      // Re-render presets list to update active highlights
      await renderPresetsList(bridge);
      await renderDepartures(bridge);

    } catch (error: any) {
      console.error('[KVV] Fetch/API error:', error);
      const errText = error.message || 'Connection failed.';
      updatePhoneUI('Error', { 
        stop: `<div class="empty-state" style="color: #e53e3e;">Connection Error: ${errText}</div>` 
      });
      await renderPresetsList(bridge);
      await renderMessage(bridge, 'Connection Error', errText);
    }
  }
}

// ─── Bootstrap ───────────────────────────────────────────────────────────────

async function main() {
  console.log('[KVV] Waiting for Even App Bridge…');
  updatePhoneUI('Waiting for bridge...');
  
  const bridge = await waitForEvenAppBridge();
  console.log('[KVV] Bridge ready');
  updatePhoneUI('Bridge Connected');

  const unsubscribeLocation = bridge.onAppLocationChanged((location) => {
    const normalized = normalizeAppLocation(location, 'even-app');
    if (!normalized) return;
    void saveLocationCache(bridge, normalized);
  });

  try {
    await bridge.startAppLocationUpdates(LOCATION_OPTIONS);
  } catch (err) {
    console.warn('[KVV] Failed to start app location updates on bootstrap:', err);
  }

  // Load preferences from Local Storage
  try {
    const savedMode = await bridge.getLocalStorage('gps-auto-mode');
    if (savedMode === 'false') {
      gpsAutoMode = false;
      // update toggle checkbox UI
      const toggle = document.getElementById('gps-auto-toggle') as HTMLInputElement;
      if (toggle) toggle.checked = false;
    }
    
    const savedIndex = await bridge.getLocalStorage('manual-selected-index');
    if (savedIndex) {
      manualSelectedIndex = parseInt(savedIndex);
    }

    const savedChecked = await bridge.getLocalStorage('checked-presets');
    if (savedChecked) {
      checkedPresets = JSON.parse(savedChecked);
    }
  } catch (err) {
    console.warn('Failed to load Local Storage preferences:', err);
  }

  // Draw the checkbox preset options list
  await renderPresetsList(bridge);

  // Trigger initial location query and departures load
  await refreshDeparturesFlow(bridge);

  // Listen to GPS Auto mode toggle switch
  const autoToggle = document.getElementById('gps-auto-toggle');
  if (autoToggle) {
    autoToggle.addEventListener('change', async (e: any) => {
      gpsAutoMode = e.target.checked;
      sessionStopOverride = null; // Clear glasses session override on GPS auto toggle change
      
      try {
        await bridge.setLocalStorage('gps-auto-mode', gpsAutoMode ? 'true' : 'false');
      } catch (err) {
        console.warn('Failed to save toggle preference:', err);
      }
      
      await renderPresetsList(bridge);
      await refreshDeparturesFlow(bridge);
    });
  }

  // Subscribe to Even Hub click/touchpad events
  const unsubscribe = bridge.onEvenHubEvent(async (event) => {
    const sysType = event.sysEvent?.eventType ?? null;
    const textEvent = event.textEvent ?? null;
    const listEvent = event.listEvent ?? null;

    const textType = textEvent?.eventType ?? null;
    const listType = listEvent?.eventType ?? null;

    const isDoubleClick = 
      sysType === OsEventTypeList.DOUBLE_CLICK_EVENT || 
      textType === OsEventTypeList.DOUBLE_CLICK_EVENT ||
      listType === OsEventTypeList.DOUBLE_CLICK_EVENT;

    const isSingleClick = !isDoubleClick && (
      sysType === OsEventTypeList.CLICK_EVENT ||
      textType === OsEventTypeList.CLICK_EVENT ||
      listType === OsEventTypeList.CLICK_EVENT ||
      textEvent !== null ||
      listEvent !== null
    );

    if (isDoubleClick) {
      if (currentView === 'departures') {
        // Double tap while in departures view -> go to selector view
        console.log('[KVV] Double tap in departures, switching to selector…');
        currentView = 'selector';
        
        // Find active stop index in checked presets list
        const checkedList = checkedPresets.map(idx => STATION_PRESETS[idx]).filter(Boolean);
        const activePresetIdx = checkedList.findIndex(preset => currentStop && preset.id === currentStop.id);
        selectorSelectedIndex = activePresetIdx >= 0 ? activePresetIdx : 0;

        // Clear any running selection timeout
        if (selectionTimeout) clearTimeout(selectionTimeout);

        await renderSelector(bridge);
      } else {
        // Double tap while in selector view -> quit app dialog
        console.log('[KVV] Double tap in selector, exiting plugin…');
        updatePhoneUI('Exiting...');
        if (selectionTimeout) clearTimeout(selectionTimeout);
        bridge.shutDownPageContainer(1); // restored to 1 to prompt user
      }
      return;
    }

    if (isSingleClick) {
      if (currentView === 'departures') {
        // Single tap while in departures -> refresh departures board
        console.log('[KVV] Single tap in departures, refreshing departures…');
        await refreshDeparturesFlow(bridge);
      } else {
        // Single tap while in selector -> cycle highlighted station
        console.log('[KVV] Single tap in selector, cycling selection…');
        const checkedList = checkedPresets.map(idx => STATION_PRESETS[idx]).filter(Boolean);
        if (checkedList.length > 0) {
          selectorSelectedIndex = (selectorSelectedIndex + 1) % checkedList.length;
          await renderSelector(bridge);

          // Start/reset 1.5s selection confirmation timer
          if (selectionTimeout) clearTimeout(selectionTimeout);
          selectionTimeout = setTimeout(async () => {
            console.log('[KVV] Selector timeout fired, confirming selection…');
            sessionStopOverride = checkedList[selectorSelectedIndex];
            currentView = 'departures';
            await refreshDeparturesFlow(bridge);
          }, 1500);
        }
      }
    }

    // Abnormal or system exit: cleanup BLE listeners
    if (sysType === OsEventTypeList.SYSTEM_EXIT_EVENT || sysType === OsEventTypeList.ABNORMAL_EXIT_EVENT) {
      console.log('[KVV] System exiting…');
      if (selectionTimeout) clearTimeout(selectionTimeout);
      unsubscribeLocation();
      await bridge.stopAppLocationUpdates().catch((err) => {
        console.warn('[KVV] Failed to stop app location updates:', err);
      });
      unsubscribe();
      return;
    }
  });

  // Refresh Button click handler
  const refreshBtn = document.getElementById('refresh-btn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', async () => {
      sessionStopOverride = null; // Reset glasses override on phone UI refresh click
      await refreshDeparturesFlow(bridge);
    });
  }
}

main().catch((err) => {
  console.error('[KVV] Fatal bootstrap error:', err);
  updatePhoneUI('Fatal Error');
});
