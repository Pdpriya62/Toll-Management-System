import { useEffect, useState } from 'react';
import { api } from '../../services/api';

const VEHICLE_CLASSES = ['CAR', 'LCV', 'TRUCK', 'BUS', 'TWO_WHEELER'];

// Monthly passes: free passage at one plaza for one vehicle class while valid.
export default function SupervisorPasses() {
  const [passes, setPasses] = useState([]);
  const [plazas, setPlazas] = useState([]);
  const [form, setForm] = useState({ vehicleNumber: '', vehicleClass: 'CAR', plazaId: '', validFrom: '', validTo: '', amount: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () => api.passes.list().then(setPasses).catch((err) => setError(err.message));
  useEffect(() => {
    load();
    api.plazas.list().then((list) => {
      setPlazas(list);
      setForm((f) => ({ ...f, plazaId: f.plazaId || list[0]?.id || '' }));
    }).catch((err) => setError(err.message));
  }, []);

  const run = async (fn) => {
    setBusy(true);
    setError('');
    try { await fn(); await load(); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  const sell = (e) => {
    e.preventDefault();
    run(async () => {
      await api.passes.create({
        vehicleNumber: form.vehicleNumber,
        vehicleClass: form.vehicleClass,
        plazaId: Number(form.plazaId),
        validFrom: form.validFrom || undefined,
        validTo: form.validTo || undefined,
        amount: Number(form.amount || 0),
      });
      setForm({ ...form, vehicleNumber: '', validFrom: '', validTo: '', amount: '' });
    });
  };

  const deactivate = (pass) => {
    if (window.confirm(`Deactivate the pass for ${pass.vehicle_number}?`)) run(() => api.passes.deactivate(pass.id));
  };

  const field = 'block px-3 py-2 border border-gray-300 rounded-lg';
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-800">Monthly Passes</h1>
        <p className="text-gray-500">A valid pass lets the vehicle through its plaza free for its class. Default validity is 30 days from today.</p>
      </div>
      {error && <p role="alert" className="bg-red-50 border border-red-200 text-red-700 p-3 rounded-lg text-sm">{error}</p>}

      <form onSubmit={sell} className="bg-white rounded-xl shadow-sm border border-gray-200 p-5 flex flex-wrap items-end gap-4">
        <label className="text-sm text-gray-700">Vehicle number
          <input required value={form.vehicleNumber} onChange={(e) => setForm({ ...form, vehicleNumber: e.target.value })} placeholder="MH12AB1234" className={`${field} w-44 uppercase`} />
        </label>
        <label className="text-sm text-gray-700">Class
          <select value={form.vehicleClass} onChange={(e) => setForm({ ...form, vehicleClass: e.target.value })} className={field}>
            {VEHICLE_CLASSES.map((c) => <option key={c}>{c}</option>)}
          </select>
        </label>
        <label className="text-sm text-gray-700">Plaza
          <select value={form.plazaId} onChange={(e) => setForm({ ...form, plazaId: e.target.value })} className={field}>
            {plazas.map((p) => <option key={p.id} value={p.id}>{p.code}</option>)}
          </select>
        </label>
        <label className="text-sm text-gray-700">Valid from
          <input type="date" value={form.validFrom} onChange={(e) => setForm({ ...form, validFrom: e.target.value })} className={field} />
        </label>
        <label className="text-sm text-gray-700">Valid to
          <input type="date" value={form.validTo} onChange={(e) => setForm({ ...form, validTo: e.target.value })} className={field} />
        </label>
        <label className="text-sm text-gray-700">Price (₹)
          <input type="number" min="0" step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} className={`${field} w-28`} />
        </label>
        <button type="submit" disabled={busy} className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50">Sell pass</button>
      </form>

      <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
        <table className="w-full">
          <thead className="bg-gray-50">
            <tr className="text-left text-sm text-gray-500">
              <th className="p-3">Vehicle</th><th className="p-3">Class</th><th className="p-3">Plaza</th>
              <th className="p-3">Valid</th><th className="p-3">Price</th><th className="p-3">Status</th><th className="p-3"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200">
            {passes.map((p) => (
              <tr key={p.id}>
                <td className="p-3 font-mono">{p.vehicle_number}</td>
                <td className="p-3">{p.vehicle_class}</td>
                <td className="p-3">{p.plaza_code}</td>
                <td className="p-3 text-sm">{p.valid_from.slice(0, 10)} to {p.valid_to.slice(0, 10)}</td>
                <td className="p-3">₹{Number(p.amount).toFixed(2)}</td>
                <td className="p-3">
                  <span className={`px-2 py-1 rounded-full text-xs font-medium ${p.valid_now ? 'bg-green-100 text-green-700' : 'bg-gray-200 text-gray-700'}`}>
                    {p.valid_now ? 'Valid' : p.active ? 'Not in date' : 'Deactivated'}
                  </span>
                </td>
                <td className="p-3">
                  {p.active && <button onClick={() => deactivate(p)} disabled={busy} className="text-sm text-red-600 hover:underline">Deactivate</button>}
                </td>
              </tr>
            ))}
            {passes.length === 0 && <tr><td colSpan={7} className="p-5 text-gray-400">No passes sold yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
