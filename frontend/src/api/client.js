export const getApiBaseUrl = () => {
  const configured = import.meta.env?.VITE_API_URL;
  return configured ? String(configured).trim().replace(/\/+$/, "") : "";
};

export const getSocketBaseUrl = () => {
  const socketUrl = import.meta.env?.VITE_SOCKET_URL;
  if (socketUrl && String(socketUrl).trim()) {
    return String(socketUrl).trim().replace(/\/+$/, "");
  }
  const apiUrl = getApiBaseUrl();
  if (apiUrl) return apiUrl;
  return typeof window !== "undefined" ? window.location.origin : "";
};

export const buildApiUrl = (endpoint) => {
  const base = getApiBaseUrl();
  if (!base) return endpoint;
  return endpoint.startsWith("/") ? `${base}${endpoint}` : `${base}/${endpoint}`;
};

export async function apiRequest(endpoint, options = {}) {
  const token = localStorage.getItem("intelliscreen_token");

  const headers = {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(options.headers || {}),
  };

  const config = {
    ...options,
    headers,
  };

  const response = await fetch(buildApiUrl(endpoint), config);
  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const errorMsg = data?.message || `Request failed with status ${response.status}`;
    const error = new Error(errorMsg);
    error.status = response.status;
    error.data = data;
    throw error;
  }

  return data;
}

// ----------------------------------------------------
// System Readiness API
// ----------------------------------------------------
export const systemApi = {
  getReadiness: async () => {
    const response = await fetch(buildApiUrl("/api/ready"));
    const data = await response.json().catch(() => ({}));
    return {
      ok: response.ok,
      status: response.status,
      ...data,
    };
  },
};

// ----------------------------------------------------
// Authentication API
// ----------------------------------------------------
export const authApi = {
  login: (email, password) =>
    apiRequest("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),

  register: (name, email, password, role = "educator", inviteCode = undefined) =>
    apiRequest("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({
        name,
        email,
        password,
        role,
        ...(inviteCode ? { inviteCode } : {}),
      }),
    }),

  getMe: () => apiRequest("/api/auth/me"),
};

// ----------------------------------------------------
// Test Management API (Admin / Educator)
// ----------------------------------------------------
export const testApi = {
  getMyTests: () => apiRequest("/api/tests"),

  getTestById: (testId) => apiRequest(`/api/tests/${testId}`),

  createTest: (payload) =>
    apiRequest("/api/tests", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateTest: (testId, payload) =>
    apiRequest(`/api/tests/${testId}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),

  deleteTest: (testId) =>
    apiRequest(`/api/tests/${testId}`, {
      method: "DELETE",
    }),

  toggleStatus: (testId) =>
    apiRequest(`/api/tests/${testId}/toggle-status`, {
      method: "PATCH",
    }),

  regenerateLink: (testId) =>
    apiRequest(`/api/tests/${testId}/regenerate-link`, {
      method: "POST",
    }),
};

// ----------------------------------------------------
// Candidate Assessment API
// ----------------------------------------------------
const CANDIDATE_TOKEN_KEY = "intelliscreen_candidate_token";

export const candidateAuthHeader = () => {
  try {
    const t = sessionStorage.getItem(CANDIDATE_TOKEN_KEY);
    return t ? { "X-Candidate-Token": t } : {};
  } catch {
    return {};
  }
};

export const candidateApi = {
  getTestInfo: (shareableLink) =>
    apiRequest(`/api/candidate/test-info/${shareableLink}`),

  validateBaseline: (imageBase64) =>
    apiRequest("/api/candidate/validate-baseline", {
      method: "POST",
      body: JSON.stringify({ imageBase64 }),
    }),

  calibrateGaze: (frames) =>
    apiRequest("/api/candidate/calibrate-gaze", {
      method: "POST",
      body: JSON.stringify({ frames }),
    }),

  startAttempt: (payload) =>
    apiRequest("/api/candidate/start-attempt", {
      method: "POST",
      headers: candidateAuthHeader(),
      body: JSON.stringify(payload),
    }),

  saveAnswer: (attemptId, questionId, selectedOption) =>
    apiRequest("/api/candidate/answer", {
      method: "POST",
      headers: candidateAuthHeader(),
      body: JSON.stringify({ attemptId, questionId, selectedOption }),
    }),

  submitTest: (attemptId) =>
    apiRequest("/api/candidate/submit", {
      method: "POST",
      headers: candidateAuthHeader(),
      body: JSON.stringify({ attemptId }),
    }),

  getAttemptStatus: (attemptId) =>
    apiRequest(`/api/candidate/attempt/${attemptId}`, {
      headers: candidateAuthHeader(),
    }),
};

// ----------------------------------------------------
// Dashboard & Audit API
// ----------------------------------------------------
export const dashboardApi = {
  getTestAttempts: (testId) =>
    apiRequest(`/api/dashboard/tests/${testId}/attempts`),

  getAttemptDetails: (attemptId) =>
    apiRequest(`/api/dashboard/attempts/${attemptId}`),

  getProctoringAudit: (attemptId) =>
    apiRequest(`/api/dashboard/attempts/${attemptId}/proctoring`),
};
