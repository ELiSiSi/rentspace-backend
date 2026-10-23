import http from 'k6/http';
import { check } from 'k6';

export const options = {
  vus: 1,
  iterations: 1,
};

export default function () {
  const baseUrl = 'http://[::1]:3000';

  const urls = [
    `${baseUrl}/health/ready`,
    `${baseUrl}/properties?city=Cairo&page=1&limit=20`,
    `${baseUrl}/units/loadunit_000001/availability?startDate=2027-06-01&endDate=2027-06-03`,
  ];

  for (const url of urls) {
    const response = http.get(url, {
      timeout: '10s',
      headers: { Connection: 'close' },
    });

    console.log(
      `URL=${url} STATUS=${response.status} ERROR=${response.error || 'none'}`,
    );

    check(response, {
      'request returns HTTP 200': (r) => r.status === 200,
    });
  }
}