export interface Stop {
  id: string;
  name: string;
  distance: number;
  latitude: number;
  longitude: number;
}

export interface Departure {
  tripId: string;
  lineName: string;
  direction: string;
  plannedTime: Date;
  estimatedTime: Date | null;
  delayMinutes: number;
  isCancelled: boolean;
}

export interface DeparturesResponse {
  departures: Departure[];
  serverTime: Date;
}

// Parse EFA's local serverTime (e.g. "2026-06-23T11:58:10") assuming Europe/Berlin timezone offset
function parseGermanyLocalTime(dateStr: string): Date {
  const tempDate = new Date(dateStr + 'Z'); 
  const month = tempDate.getUTCMonth(); 
  const day = tempDate.getUTCDate();
  
  let offset = '+01:00'; // Default CET
  
  if (month > 2 && month < 9) {
    offset = '+02:00'; // April to September is CEST
  } else if (month === 2) {
    // March: DST starts on the last Sunday
    const lastSunday = 31 - (new Date(tempDate.getUTCFullYear(), 2, 31).getUTCDay());
    if (day >= lastSunday) {
      offset = '+02:00';
    }
  } else if (month === 9) {
    // October: DST ends on the last Sunday
    const lastSunday = 31 - (new Date(tempDate.getUTCFullYear(), 9, 31).getUTCDay());
    if (day < lastSunday) {
      offset = '+02:00';
    }
  }
  
  return new Date(dateStr + offset);
}

// Helper to fetch with fallback strategies for production/mobile environments
async function fetchWithFallback(targetUrl: string): Promise<any> {
  // 1. If in development environment (running Vite dev server), route via the local Vite proxy
  if (import.meta.env.DEV) {
    const localUrl = targetUrl.replace('https://www.kvv.de', '/api/kvv');
    const res = await fetch(localUrl);
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${text.substring(0, 100)}`);
    }
    try {
      return JSON.parse(text);
    } catch (e) {
      throw new Error(`Failed to parse local response JSON: ${text.substring(0, 100)}`);
    }
  }

  // Connection strategies to try sequentially on-device (production build)
  const strategies = [
    {
      name: 'Direct Request',
      getUrl: (url: string) => url,
    },
    {
      name: 'corsproxy.io',
      getUrl: (url: string) => `https://corsproxy.io/?url=${encodeURIComponent(url)}`,
    },
    {
      name: 'CodeTabs Proxy',
      getUrl: (url: string) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(url)}`,
    }
  ];

  let lastError: any = null;

  for (const strategy of strategies) {
    try {
      const requestUrl = strategy.getUrl(targetUrl);
      const res = await fetch(requestUrl);
      const text = await res.text();

      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from ${strategy.name}: ${text.substring(0, 80)}`);
      }

      try {
        return JSON.parse(text);
      } catch (jsonErr) {
        throw new Error(`Invalid JSON from ${strategy.name} (Response: ${text.substring(0, 100)}...)`);
      }
    } catch (err: any) {
      console.warn(`[KVV] Strategy "${strategy.name}" failed:`, err.message || err);
      lastError = err;
    }
  }

  throw lastError || new Error('All connection strategies failed.');
}

export async function fetchStops(lat: number, lon: number): Promise<Stop[]> {
  const targetUrl = `https://www.kvv.de/tunnelEfaDirect.php?action=XML_COORD_REQUEST&commonMacro=coord&type_1=STOP&inclFilter=1&radius_1=1000&coord=${lon.toFixed(5)}:${lat.toFixed(5)}:WGS84%5Bdd.ddddd%5D&outputFormat=RapidJSON`;
  
  const data = await fetchWithFallback(targetUrl);
  const locations = data.locations;
  if (!Array.isArray(locations)) return [];

  return locations
    .filter((item: any) => item.type === 'stop')
    .map((item: any) => ({
      id: item.id,
      name: item.name,
      distance: item.properties?.distance || 0,
      latitude: 0,
      longitude: 0,
    }));
}

export async function fetchDepartures(stopId: string): Promise<DeparturesResponse> {
  const targetUrl = `https://www.kvv.de/tunnelEfaDirect.php?action=XML_DM_REQUEST&outputFormat=RapidJSON&stateless=1&type_dm=any&name_dm=${encodeURIComponent(stopId)}&mode=direct&useRealtime=1&limit=10`;
  
  const data = await fetchWithFallback(targetUrl);
  
  let serverTime = new Date();
  if (Array.isArray(data.parameters)) {
    const param = data.parameters.find((p: any) => p.name === 'serverTime');
    if (param && param.value) {
      serverTime = parseGermanyLocalTime(param.value);
    }
  }

  const stopEvents = data.stopEvents;
  if (!Array.isArray(stopEvents)) {
    return { departures: [], serverTime };
  }

  const departures = stopEvents.map((item: any) => {
    const planned = new Date(item.departureTimePlanned);
    const estimated = item.departureTimeEstimated ? new Date(item.departureTimeEstimated) : null;
    const isCancelled = item.realtimeStatus?.includes('TRIP_CANCELLED') || item.realtimeStatus?.includes('CANCELLED') || false;
    
    let delayMinutes = 0;
    if (estimated && planned) {
      delayMinutes = Math.max(0, Math.floor((estimated.getTime() - planned.getTime()) / 60000));
    }

    return {
      tripId: item.properties?.RealtimeTripId || item.properties?.AVMSTripID || Math.random().toString(),
      lineName: item.transportation?.number || item.transportation?.disassembledName || '?',
      direction: item.transportation?.destination?.name || 'Unknown',
      plannedTime: planned,
      estimatedTime: estimated,
      delayMinutes,
      isCancelled,
    };
  });

  return { departures, serverTime };
}
