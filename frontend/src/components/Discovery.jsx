import React, { useState, useEffect } from "react";
import { api } from "../services/api";

export default function Discovery({ user, onBookDoctor }) {
  const [doctors, setDoctors] = useState([]);
  const [hospitals, setHospitals] = useState([]);
  const [articles, setArticles] = useState([]);
  const [specialties, setSpecialties] = useState([]);
  const [filters, setFilters] = useState({ search: "", specialty: "", city: "" });
  const [hospitalFilter, setHospitalFilter] = useState({ search: "", city: "" });
  const [selectedDoctor, setSelectedDoctor] = useState(null);
  const [selectedArticle, setSelectedArticle] = useState(null);
  const [slots, setSlots] = useState([]);
  const [tab, setTab] = useState("doctors");

  const canBook = Boolean(onBookDoctor) && (!user || user.role === "patient");

  useEffect(() => {
    async function loadData() {
      try {
        const [docRes, hospRes, artRes, specRes] = await Promise.all([
          api.getDoctors(filters),
          api.getHospitals(filters.city),
          api.getArticles(),
          api.getSpecialties(),
        ]);
        setDoctors(docRes.data || []);
        setHospitals(hospRes.data || []);
        setArticles(artRes.data || []);
        setSpecialties(specRes.data || []);
      } catch (err) {
        console.error("Discovery load error:", err);
      }
    }
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!selectedArticle) return undefined;
    function handleKeyDown(e) {
      if (e.key === "Escape") setSelectedArticle(null);
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedArticle]);

  async function search() {
    try {
      const res = await api.getDoctors(filters);
      setDoctors(res.data || []);
    } catch (err) {
      console.error(err);
    }
  }

  async function viewDoctor(doctor) {
    setSelectedDoctor(doctor);
    try {
      await api.getDoctor(doctor.id);
      const slotRes = await api.getSlots({ doctorId: doctor.id });
      setSlots(slotRes.data || []);
    } catch (err) {
      console.error(err);
    }
  }

  const filteredHospitals = hospitals.filter((h) => {
    const q = hospitalFilter.search.trim().toLowerCase();
    const c = hospitalFilter.city.trim().toLowerCase();
    const matchesName = !q || h.name.toLowerCase().includes(q) || (h.address || "").toLowerCase().includes(q);
    const matchesCity = !c || h.city.toLowerCase().includes(c);
    return matchesName && matchesCity;
  });

  return (
    <div className="dashboard">
      <div className="dashboard-header">
        <h2>Discover Healthcare</h2>
      </div>

      <div className="discovery-tabs">
        {["doctors", "hospitals", "articles"].map((t) => (
          <button key={t} className={`tab-btn ${tab === t ? "active" : ""}`} onClick={() => setTab(t)}>
            {t.charAt(0).toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>

      {tab === "doctors" && (
        <>
          <div className="search-bar">
            <input placeholder="Search doctors..." value={filters.search} onChange={(e) => setFilters({ ...filters, search: e.target.value })} />
            <select value={filters.specialty} onChange={(e) => setFilters({ ...filters, specialty: e.target.value })}>
              <option value="">All Specialties</option>
              {specialties.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <input placeholder="City" value={filters.city} onChange={(e) => setFilters({ ...filters, city: e.target.value })} />
            <button className="btn-primary" onClick={search}>Search</button>
          </div>
          <div className="records-grid">
            {doctors.map((d) => (
              <div key={d.id} className="record-card clickable" onClick={() => viewDoctor(d)}>
                <h4>{d.name}</h4>
                <p>{d.specialtyName} · {d.city}</p>
                <p>⭐ {d.rating} · {d.experience} yrs exp</p>
                {canBook && (
                  <div className="doctor-card-actions">
                    <button
                      type="button"
                      className="btn-primary btn-sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        onBookDoctor(d);
                      }}
                    >
                      Book Appointment
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
          {selectedDoctor && (
            <div className="doctor-detail">
              <div className="doctor-detail-header">
                <div>
                  <h3>{selectedDoctor.name}</h3>
                  <p>{selectedDoctor.bio}</p>
                </div>
                {canBook && (
                  <button type="button" className="btn-primary" onClick={() => onBookDoctor(selectedDoctor)}>
                    Book Appointment
                  </button>
                )}
              </div>
              <h4>Available Slots ({slots.length})</h4>
              <div className="slot-grid">
                {slots.slice(0, 12).map((s) => (
                  <span key={s.id} className="slot-chip">{s.date} {s.time}</span>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {tab === "hospitals" && (
        <>
          <div className="search-bar">
            <input
              placeholder="Search hospitals by name or address..."
              value={hospitalFilter.search}
              onChange={(e) => setHospitalFilter({ ...hospitalFilter, search: e.target.value })}
            />
            <input
              placeholder="Filter by city..."
              value={hospitalFilter.city}
              onChange={(e) => setHospitalFilter({ ...hospitalFilter, city: e.target.value })}
            />
            {(hospitalFilter.search || hospitalFilter.city) && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setHospitalFilter({ search: "", city: "" })}
              >
                Clear
              </button>
            )}
          </div>
          {filteredHospitals.length === 0 ? (
            <p className="empty-state">No hospitals match your filter.</p>
          ) : (
            <div className="records-grid">
              {filteredHospitals.map((h) => (
                <div key={h.id} className="record-card">
                  <h4>{h.name}</h4>
                  <p>{h.city}</p>
                  <p className="text-muted">{h.address}</p>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {tab === "articles" && (
        <>
          <div className="records-grid">
            {articles.map((a) => (
              <div key={a.id} className="record-card article-card">
                <span className="badge">{a.category}</span>
                <h4>{a.title}</h4>
                <p>{a.summary}</p>
                <div className="doctor-card-actions">
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    onClick={() => setSelectedArticle(a)}
                  >
                    Read More
                  </button>
                </div>
              </div>
            ))}
          </div>

          {selectedArticle && (
            <div
              className="modal-backdrop"
              role="dialog"
              aria-modal="true"
              aria-labelledby="article-modal-title"
              onClick={() => setSelectedArticle(null)}
            >
              <div className="article-modal" onClick={(e) => e.stopPropagation()}>
                <span className="badge">{selectedArticle.category}</span>
                <h3 id="article-modal-title">{selectedArticle.title}</h3>
                <p className="article-modal-summary">{selectedArticle.summary}</p>
                <div className="article-modal-body">
                  <p>{selectedArticle.content}</p>
                </div>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => setSelectedArticle(null)}
                >
                  Close
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
