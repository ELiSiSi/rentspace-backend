import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const searchDuration = new Trend('property_search_duration');
const searchFailure = new Rate('property_search_failure');

const baseUrl = (
  __ENV.BASE_URL || 'http://host.docker.internal:3001'
).replace(/\/+$/, '');

export const options = {
  vus: Number(__ENV.VUS || 5),
  duration: __ENV.DURATION || '30s',
};

const cities = [
  'Cairo',
  'Giza',
  'Alexandria',
  'Mansoura',
  'Tanta',
  'Aswan',
  'Luxor',
  'Hurghada',
];

export default function () {
  const city = cities[Math.floor(Math.random() * cities.length)];
  const page = 1 + Math.floor(Math.random() * 100);

  const url =
    `${baseUrl}/properties?city=${encodeURIComponent(city)}` +
    `&page=${page}&limit=20`;

  const response = http.get(url, {
    tags: { name: 'GET /properties search' },
    timeout: '10s',
  });

  searchDuration.add(response.timings.duration);

  const successful = check(response, {
    'search returns HTTP 200': (r) => r.status === 200,
  });

  searchFailure.add(!successful);

  sleep(0.2);
}
