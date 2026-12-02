import { useEffect, useState } from 'react';
import { api } from '../../services/api';

// Mock FASTag bank: issue tags and top up wallets. Lane FASTag payments debit these balances.
export default function SupervisorFastag() {
  const [wallets, setWallets] = useState([]);
  const [form, setForm] = useState({ vehicleNumber: '', tagId: '', balance: '' });
  const [topups, setTopups] = useState({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () => api.fastag.list().then(setWallets).catch((err) => setError(err.message));
  useEffect(() => { load(); }, []);

  const run = async (fn) => {
    setBusy(true);
    setError('');
    try { await fn(); await load(); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  const issue = (e) => {
    e.preventDefault();
    run(async () => {
      await api.fastag.create(form.vehicleNumber, form.tagId, Number(form.balance || 0));
      setForm({ vehicleNumber: '', tagId: '', balance: '' });
    });
  };

  const topup = (e, wallet) => {
    e.preventDefault();
    run(async () => {
      await api.fastag.topup(wallet.id, Number(topups[wallet.id]));
      setTopups({ ...topups, [wallet.id]: '' });
    });
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-800">FASTag Wallets (mock)</h1>
        <p className="text-gray-500">A FASTag lane payment debits the vehicle's wallet; a void refunds it. Low balance is declined at the lane.</p>
      </div>
      {error && <p role="alert" className="bg-red-50 border border-red-200 text-red-700 p-3 rounded-lg text-sm">{error}</p>}

      <form onSubmit={issue} className="bg-white rounded-xl shadow-sm border border-gray-200 p-5 flex flex-wrap items-end gap-4">
        <label className="text-sm text-gray-700">
          Vehicle number
          <input required value={form.vehicleNumber} onChange={(e) => setForm({ ...form, vehicleNumber: e.target.value })}
            placeholder="MH12AB1234" className="block w-44 px-3 py-2 border border-gray-300 rounded-lg uppercase" />
        </label>
        <label className="text-sm text-gray-700">
          Tag ID
          <input required minLength={6} maxLength={30} value={form.tagId} onChange={(e) => setForm({ ...form, tagId: e.target.value })}
            className="block w-44 px-3 py-2 border border-gray-300 rounded-lg uppercase" />
        </label>
        <label className="text-sm text-gray-700">
          Opening balance (₹)
          <input type="number" min="0" step="0.01" value={form.balance} onChange={(e) => setForm({ ...form, balance: e.target.value })}
            className="block w-36 px-3 py-2 border border-gray-300 rounded-lg" />
        </label>
        <button type="submit" disabled={busy} className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50">Issue tag</button>
      </form>

      <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
        <table className="w-full">
          <thead className="bg-gray-50">
            <tr className="text-left text-sm text-gray-500">
              <th className="p-3">Vehicle</th>
              <th className="p-3">Tag</th>
              <th className="p-3">Balance</th>
              <th className="p-3">Top up</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200">
            {wallets.map((w) => (
              <tr key={w.id}>
                <td className="p-3 font-mono">{w.vehicle_number}</td>
                <td className="p-3 font-mono text-sm">{w.tag_id}</td>
                <td className={`p-3 font-medium ${Number(w.balance) < 100 ? 'text-red-600' : 'text-gray-900'}`}>₹{Number(w.balance).toFixed(2)}</td>
                <td className="p-3">
                  <form onSubmit={(e) => topup(e, w)} className="flex gap-2">
                    <input type="number" min="1" step="0.01" required aria-label={`Top up amount for ${w.vehicle_number}`}
                      value={topups[w.id] || ''} onChange={(e) => setTopups({ ...topups, [w.id]: e.target.value })}
                      className="w-28 px-2 py-1 border border-gray-300 rounded" />
                    <button type="submit" disabled={busy} className="px-3 py-1 text-sm border border-gray-300 rounded hover:bg-gray-100">Add</button>
                  </form>
                </td>
              </tr>
            ))}
            {wallets.length === 0 && <tr><td colSpan={4} className="p-5 text-gray-400">No tags issued yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
