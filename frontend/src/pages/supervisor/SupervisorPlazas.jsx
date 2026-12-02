import { useEffect, useState } from 'react';
import { api } from '../../services/api';

export default function SupervisorPlazas() {
  const [plazas, setPlazas] = useState([]);
  const [form, setForm] = useState({ name: '', code: '' });
  const [laneInputs, setLaneInputs] = useState({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () => api.plazas.list().then(setPlazas).catch((err) => setError(err.message));
  useEffect(() => { load(); }, []);

  const run = async (fn) => {
    setBusy(true);
    setError('');
    try { await fn(); await load(); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  const addPlaza = (e) => {
    e.preventDefault();
    run(async () => {
      await api.plazas.create(form.name, form.code.toUpperCase());
      setForm({ name: '', code: '' });
    });
  };

  const addLane = (e, plaza) => {
    e.preventDefault();
    const next = Math.max(0, ...plaza.lanes.map((l) => l.lane_number)) + 1;
    run(() => api.plazas.addLane(plaza.id, Number(laneInputs[plaza.id] || next)));
  };

  const toggleLane = (lane) => {
    const status = lane.status === 'OPEN' ? 'CLOSED' : 'OPEN';
    if (status === 'CLOSED' && !window.confirm(`Close lane ${lane.lane_number}? Vehicles will be refused.`)) return;
    run(() => api.plazas.setLaneStatus(lane.id, status));
  };

  const rename = (plaza) => {
    const name = window.prompt('New plaza name', plaza.name);
    if (name && name.trim() && name !== plaza.name) run(() => api.plazas.rename(plaza.id, name.trim()));
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-800">Plazas and Lanes</h1>
        <p className="text-gray-500">Add plazas and lanes, and open or close lanes. A new plaza needs its own rate cards before it can charge.</p>
      </div>

      {error && <p role="alert" className="bg-red-50 border border-red-200 text-red-700 p-3 rounded-lg text-sm">{error}</p>}

      <form onSubmit={addPlaza} className="bg-white rounded-xl shadow-sm border border-gray-200 p-5 flex flex-wrap items-end gap-4">
        <label className="text-sm text-gray-700">
          Plaza name
          <input required maxLength={100} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })}
            className="block w-64 px-3 py-2 border border-gray-300 rounded-lg" />
        </label>
        <label className="text-sm text-gray-700">
          Code
          <input required pattern="(?:[A-Za-z0-9_]|-){2,20}" title="2-20 letters, digits, - or _" value={form.code}
            onChange={(e) => setForm({ ...form, code: e.target.value })}
            className="block w-40 px-3 py-2 border border-gray-300 rounded-lg uppercase" />
        </label>
        <button type="submit" disabled={busy} className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50">
          Add plaza
        </button>
      </form>

      {plazas.map((plaza) => (
        <section key={plaza.id} className="bg-white rounded-xl shadow-sm border border-gray-200 p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-gray-800">{plaza.name} <span className="text-gray-400 font-normal">({plaza.code})</span></h2>
            <button onClick={() => rename(plaza)} disabled={busy} className="text-sm text-blue-600 hover:underline">Rename</button>
          </div>
          <ul className="flex flex-wrap gap-3 mb-4">
            {plaza.lanes.map((lane) => (
              <li key={lane.id} className="flex items-center gap-3 px-3 py-2 border border-gray-200 rounded-lg">
                <span className="font-medium">Lane {lane.lane_number}</span>
                <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${lane.status === 'OPEN' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                  {lane.status}
                </span>
                <button onClick={() => toggleLane(lane)} disabled={busy} className="text-sm text-blue-600 hover:underline">
                  {lane.status === 'OPEN' ? 'Close' : 'Open'}
                </button>
              </li>
            ))}
            {plaza.lanes.length === 0 && <li className="text-gray-400">No lanes yet.</li>}
          </ul>
          <form onSubmit={(e) => addLane(e, plaza)} className="flex items-end gap-3">
            <label className="text-sm text-gray-700">
              Lane number
              <input type="number" min="1" placeholder={String(Math.max(0, ...plaza.lanes.map((l) => l.lane_number)) + 1)}
                value={laneInputs[plaza.id] || ''} onChange={(e) => setLaneInputs({ ...laneInputs, [plaza.id]: e.target.value })}
                className="block w-28 px-3 py-2 border border-gray-300 rounded-lg" />
            </label>
            <button type="submit" disabled={busy} className="px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-100 disabled:opacity-50">
              Add lane
            </button>
          </form>
        </section>
      ))}
    </div>
  );
}
