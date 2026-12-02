import { useEffect, useState } from 'react';
import { api } from '../../services/api';

const STATUS_STYLE = {
  OK: 'bg-green-100 text-green-700',
  DEGRADED: 'bg-amber-100 text-amber-800',
  FAULT: 'bg-red-100 text-red-700',
  OFFLINE: 'bg-gray-200 text-gray-700',
};

export default function SupervisorDevices() {
  const [devices, setDevices] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    const load = () => api.devices.list().then((d) => { setDevices(d); setError(''); }).catch((err) => setError(err.message));
    load();
    // Offline is decided by heartbeat age, so poll rather than wait for events that never come.
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-800">Device Health</h1>
        <p className="text-gray-500">Lane devices send a heartbeat every few seconds. No heartbeat for 30 s means offline.</p>
      </div>
      {error && <p role="alert" className="bg-red-50 border border-red-200 text-red-700 p-3 rounded-lg text-sm">{error}</p>}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
        <table className="w-full">
          <thead className="bg-gray-50">
            <tr className="text-left text-sm text-gray-500">
              <th className="p-3">Device</th>
              <th className="p-3">Type</th>
              <th className="p-3">Lane</th>
              <th className="p-3">Status</th>
              <th className="p-3">Detail</th>
              <th className="p-3">Last heartbeat</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200">
            {devices.map((d) => {
              const status = d.online ? d.status : 'OFFLINE';
              return (
                <tr key={d.id}>
                  <td className="p-3 font-mono">{d.id}</td>
                  <td className="p-3">{d.device_type}</td>
                  <td className="p-3">{d.lane_id}</td>
                  <td className="p-3"><span className={`px-2 py-1 rounded-full text-xs font-medium ${STATUS_STYLE[status]}`}>{status}</span></td>
                  <td className="p-3 text-sm text-gray-600">{d.detail || '—'}</td>
                  <td className="p-3 text-sm">{new Date(d.last_seen).toLocaleString()}</td>
                </tr>
              );
            })}
            {devices.length === 0 && (
              <tr><td colSpan={6} className="p-5 text-gray-400">No devices have reported yet. Start the device simulator.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
