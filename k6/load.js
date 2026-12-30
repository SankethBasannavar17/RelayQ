import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';

// Formal definitions:
// - Eligible job: status IN ('PENDING', 'RETRY_SCHEDULED') AND available_at <= NOW()
// - HTTP submit p95: http_req_duration p(95) for POST /api/v1/jobs returning 202/200
// Measure queue-wait and end-to-end p95 separately from PostgreSQL timestamps or /actuator/prometheus.

const submitLatency = new Trend('relayq_submit_duration_ms');
const idempotentHit = new Rate('relayq_idempotent_replay_rate');

export const options = {
  stages: [
    { duration: '15s', target: 10 },
    { duration: '30s', target: 25 },
    { duration: '15s', target: 0 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<250'],
  },
};

const BASE_URL = __ENV.RELAYQ_URL || 'http://localhost:8080';
const API_KEY = __ENV.RELAYQ_API_KEY || 'relayq-local-dev-key';

export default function () {
  const uniqueKey = `k6-${__VU}-${__ITER}-${Date.now()}`;
  const payload = JSON.stringify({
    type: 'ECHO',
    payload: { vu: __VU, iter: __ITER },
    priority: 0,
    maxAttempts: 3,
  });
  const params = {
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': API_KEY,
      'Idempotency-Key': uniqueKey,
    },
  };

  const res = http.post(`${BASE_URL}/api/v1/jobs`, payload, params);
  submitLatency.add(res.timings.duration);
  idempotentHit.add(res.headers['X-Idempotent-Replay'] === 'true');

  check(res, {
    'accepted (202)': (r) => r.status === 202,
    'has job id': (r) => Boolean(r.json('id')),
  });

  // Verify idempotency replay every 10th iteration
  if (__ITER % 10 === 0) {
    const replay = http.post(`${BASE_URL}/api/v1/jobs`, payload, params);
    check(replay, {
      'replay returns 200': (r) => r.status === 200,
      'replay header is true': (r) => r.headers['X-Idempotent-Replay'] === 'true',
    });
  }

  sleep(0.1);
}
