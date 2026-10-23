import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const BASE_URL = (
  __ENV.BASE_URL || 'http://[::1]:3000'
).replace(/\/+$/, '');

const searchLatency = new Trend(
  'property_search_latency',
  true,
);

const availabilityLatency = new Trend(
  'unit_availability_latency',
  true,
);

const bookingListLatency = new Trend(
  'booking_list_latency',
  true,
);

const bookingListBytes = new Trend(
  'booking_list_response_bytes',
);

const apiErrors = new Rate('api_errors');

const scenarios = {
  api_load: {
    executor: 'ramping-vus',
    startVUs: 2,
    stages: [
      { duration: '10s', target: 2 },
      { duration: '15s', target: 5 },
      { duration: '15s', target: 10 },
      { duration: '10s', target: 0 },
    ],
    exec: 'browsePropertiesAndAvailability',
  },
};

// Optional: one large booking-list request for memory profiling.
// Set AUTH_TOKEN only after obtaining a valid token for the
// load-test guest that owns the 100,000 seeded bookings.
if (__ENV.AUTH_TOKEN) {
  scenarios.bookings_list_memory_probe = {
    executor: 'shared-iterations',
    startTime: '1m30s',
    vus: 1,
    iterations: 1,
    exec: 'listMyBookings',
  };
}

export const options = {
  scenarios,
  thresholds: {
    http_req_failed: ['rate<0.01'],
    checks: ['rate>0.95'],
    api_errors: ['rate<0.01'],
    property_search_latency: ['p(95)<1000'],
    unit_availability_latency: ['p(95)<1000'],
  },
};

export function browsePropertiesAndAvailability() {
  const page = ((__VU + __ITER - 1) % 50) + 1;

  const searchResponse = http.get(
    `${BASE_URL}/properties?city=Cairo&page=${page}&limit=20`,
    {
      tags: { endpoint: 'property-search' },
      timeout: '30s',
    },
  );

  searchLatency.add(searchResponse.timings.duration);

  const searchPassed = check(searchResponse, {
    'property search returns HTTP 200': (response) =>
      response.status === 200,

    'property search returns an items array': (response) => {
      if (response.status !== 200) return false;

      try {
        return Array.isArray(response.json('items'));
      } catch {
        return false;
      }
    },
  });

  apiErrors.add(searchPassed ? 0 : 1);

  // Use seeded unit IDs to exercise availability queries
  // against the database containing the 100,000 bookings.
  const unitNumber =
    ((__VU * 7919 + __ITER) % 100000) + 1;

  const unitId = `loadunit_${String(unitNumber).padStart(6, '0')}`;

  const availabilityResponse = http.get(
    `${BASE_URL}/units/${unitId}/availability` +
      '?startDate=2027-06-01&endDate=2027-06-03',
    {
      tags: { endpoint: 'unit-availability' },
      timeout: '30s',
    },
  );

  availabilityLatency.add(
    availabilityResponse.timings.duration,
  );

  const availabilityPassed = check(availabilityResponse, {
    'unit availability returns HTTP 200': (response) =>
      response.status === 200,
  });

  apiErrors.add(availabilityPassed ? 0 : 1);

  sleep(0.5);
}

export function listMyBookings() {
  const response = http.get(`${BASE_URL}/bookings/me`, {
    headers: {
      Authorization: `Bearer ${__ENV.AUTH_TOKEN}`,
    },
    tags: { endpoint: 'bookings-list-memory-probe' },
    timeout: '60s',
  });

  bookingListLatency.add(response.timings.duration);
  bookingListBytes.add(response.body ? response.body.length : 0);

  const passed = check(response, {
    'booking list returns HTTP 200': (result) =>
      result.status === 200,
  });

  apiErrors.add(passed ? 0 : 1);
}
