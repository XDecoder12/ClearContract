import { setToken, getToken, removeToken } from './utils/storage.js';

const API_BASE_URL = 'http://localhost:5001';

export const login = async (email, password) => {
  const response = await fetch(`${API_BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ email, password })
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error(data.error || 'Login failed.');
  }

  await setToken(data.token);
  await chrome.storage.local.set({
    userId: data.userId
  });

  return data;
};

export const getAuthToken = async () => {
  return await getToken();
};

export const getScanHistory = async (cursor) => {
  const token = await getAuthToken();

  if (!token) {
    throw new Error('Authentication required.');
  }

  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
  const response = await fetch(`${API_BASE_URL}/api/scans${query}`, {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${token}`,
    },
  });

  const data = await response.json();

  if (response.status === 401) {
    await logout();
    throw new Error('Your session has expired. Please log in again.');
  }

  if (!response.ok) {
    throw new Error(data.error || 'Failed to retrieve scan history.');
  }

  return data;
};

export const logout = async () => {
  await removeToken();
};

export const deleteScan = async (scanId) => {
  const token = await getAuthToken();

  if (!token) {
    throw new Error('Authentication required.');
  }

  const response = await fetch(
    `${API_BASE_URL}/api/scans/${encodeURIComponent(scanId)}`,
    {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token}`
      }
    }
  );

  if (response.status === 401) {
    await logout();
    throw new Error('Your session has expired. Please log in again.');
  }

  const data = await response.json();

  if (!response.ok) {
    throw new Error(data.error || 'Failed to delete scan.');
  }

  return data;
};
