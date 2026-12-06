import { NavLink, Route, Routes } from 'react-router-dom';
import { type Health, useApi } from './api';
import { fmtAgo } from './format';
import Compare from './pages/Compare';
import Overview from './pages/Overview';
import RunDetail from './pages/RunDetail';
import Runners from './pages/Runners';
import Runs from './pages/Runs';
import Workflow from './pages/Workflow';

export default function App() {
  const { data: health } = useApi<Health>('/api/health', 20_000);
  return (
    <div className="shell">
      <nav className="side">
        <div className="brand">ci<span>Dash</span></div>
        <NavLink to="/" end>Overview</NavLink>
        <NavLink to="/runs">Runs</NavLink>
        <NavLink to="/runners">Runners</NavLink>
        <NavLink to="/compare">Compare</NavLink>
        {health && (
          <div className="sync">
            <div>{health.repo}</div>
            <div>synced {fmtAgo(health.last_sync_at)}</div>
            <div>{health.counts.runs.toLocaleString()} runs · {health.counts.jobs.toLocaleString()} jobs</div>
            {health.sync?.last_error && <div className="bad" title={health.sync.last_error}>sync error</div>}
            {health.hosts?.last_error && <div className="bad" title={health.hosts.last_error}>host collectors error</div>}
          </div>
        )}
      </nav>
      <main>
        <Routes>
          <Route path="/" element={<Overview health={health} />} />
          <Route path="/runs" element={<Runs health={health} />} />
          <Route path="/runs/:id" element={<RunDetail health={health} />} />
          <Route path="/workflows/:name" element={<Workflow health={health} />} />
          <Route path="/runners" element={<Runners />} />
          <Route path="/compare" element={<Compare />} />
        </Routes>
      </main>
    </div>
  );
}
