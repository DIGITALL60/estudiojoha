import { fetchAPI } from "@/lib/api";
import { useState, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Plus, Search, Clock, DollarSign, Edit2, Trash2, X, Save, AlertCircle, Sparkles, Eye, Zap, Sun, Droplets, PartyPopper, Scissors, Activity, Loader2, FolderPlus, ArrowRightLeft, Check } from "lucide-react";
import AdminLayout from "./AdminLayout";

const CATEGORY_ICONS: Record<string, any> = {
  "Uñas": Sparkles,
  "Pies": Droplets,
  "Cejas y Pestañas": Eye,
  "Depi Definitiva": Zap,
  "Cama Solar": Sun,
  "Facial": Sparkles,
  "Eventos": PartyPopper,
  "default": Scissors
};

interface Service {
  id: string;
  name: string;
  category: string;
  duration: number;
  price: number;
  cod: string | null;
  imageUrl?: string | null;
  recipes?: { productId: string; amount: number }[];
}

export interface Product {
  id: string;
  name: string;
  unit: string;
  price?: number;
}

// Removed hardcoded categories

function ServiceModal({
  service,
  categories,
  products,
  onClose,
  onSave,
}: {
  service: Service;
  categories: string[];
  products: Product[];
  onClose: () => void;
  onSave: (s: Service, isNew: boolean) => void;
}) {
  const [form, setForm] = useState({ ...service });
  const [saving, setSaving] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [error, setError] = useState("");
  const [isNewCat, setIsNewCat] = useState(!categories.includes(service.category) && !!service.category);
  const [newCatValue, setNewCatValue] = useState(!categories.includes(service.category) ? service.category : "");

  const addRecipe = () => {
    setForm(f => ({ ...f, recipes: [...(f.recipes || []), { productId: products[0]?.id || "", amount: 1 }] }));
  };

  const updateRecipe = (idx: number, field: string, val: any) => {
    setForm(f => {
      const rs = [...(f.recipes || [])];
      rs[idx] = { ...rs[idx], [field]: val };
      return { ...f, recipes: rs };
    });
  };

  const removeRecipe = (idx: number) => {
    setForm(f => {
      const rs = [...(f.recipes || [])];
      rs.splice(idx, 1);
      return { ...f, recipes: rs };
    });
  };

  const handleImageChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return alert("Máximo 5MB. Por favor comprimí la imagen.");

    const reader = new FileReader();
    reader.onload = async () => {
      const base64 = reader.result as string;
      // Show preview immediately
      setForm(f => ({ ...f, imageUrl: base64 }));

      // Upload to Cloudinary in background
      setUploadingImage(true);
      try {
        const res = await fetchAPI("/api/data/upload", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ image: base64, folder: "estudiojoha/services" }),
        });
        if (res.ok) {
          const { url } = await res.json();
          setForm(f => ({ ...f, imageUrl: url }));
        }
      } catch {
        // Keep base64 as fallback if upload fails
      } finally {
        setUploadingImage(false);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSave = async () => {
    if (!form.name.trim() || !form.category.trim()) {
      setError("Nombre y categoría son obligatorios"); return;
    }
    if (uploadingImage) {
      setError("Esperá a que termine de subir la imagen..."); return;
    }
    setSaving(true); setError("");
    try {
      const isNew = !service.id;
      const url = isNew ? "/api/data/services" : `/api/data/services/${service.id}`;
      const method = isNew ? "POST" : "PATCH";

      const res = await fetchAPI(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      if (!res.ok) throw new Error();
      const updated = await res.json();
      onSave(updated, isNew);
      onClose();
    } catch {
      setError("Error al guardar. Verificá la conexión.");
    } finally { setSaving(false); }
  };

  // Cálculo del costo total de insumos y rentabilidad neta para este servicio
  const totalInsumosCost = (form.recipes || []).reduce((sum, r) => {
    const prod = products.find(p => p.id === r.productId);
    return sum + ((prod?.price || 0) * (Number(r.amount) || 0));
  }, 0);

  const servicePrice = Number(form.price) || 0;
  const netProfit = servicePrice - totalInsumosCost;
  const profitMargin = servicePrice > 0 ? Math.round((netProfit / servicePrice) * 100) : 0;

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      className="fixed inset-0 z-[100] flex items-center justify-center p-3 sm:p-4 bg-background/80 backdrop-blur-sm">
      <motion.div initial={{ scale: 0.96, y: 8 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
        className="bg-card border border-border shadow-2xl rounded-xl w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden">
        
        {/* Header fijo con botón de cerrar */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-border/40 shrink-0 bg-card">
          <div>
            <h3 className="text-sm font-semibold text-foreground">{service.id ? "Editar servicio" : "Nuevo servicio"}</h3>
            <p className="text-[11px] text-muted-foreground">Configurá datos, insumos descontados y rentabilidad</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/40 transition-colors"
            title="Cerrar ventana"
          >
            <X size={16} />
          </button>
        </div>

        {/* Cuerpo scrolleable para evitar que se desborde en tablets y móviles */}
        <div className="p-5 space-y-4 flex-1 overflow-y-auto overscroll-contain touch-pan-y scrollbar-thin">
          <div>
            <label className="text-[9px] font-bold tracking-widest text-muted-foreground uppercase block mb-1.5">Nombre *</label>
            <input type="text" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
              className="w-full bg-background border border-border rounded-sm px-3 py-2.5 text-xs text-foreground focus:outline-none focus:border-primary" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <label className="text-[9px] font-bold tracking-widest text-muted-foreground uppercase block mb-1.5">Categoría *</label>
              <select
                value={isNewCat ? "__nueva__" : form.category}
                onChange={e => {
                  if (e.target.value === "__nueva__") {
                    setIsNewCat(true);
                    setForm(f => ({ ...f, category: "" }));
                  } else {
                    setIsNewCat(false);
                    setNewCatValue("");
                    setForm(f => ({ ...f, category: e.target.value }));
                  }
                }}
                className="w-full bg-background border border-border rounded-sm px-3 py-2.5 text-xs text-foreground focus:outline-none focus:border-primary appearance-none cursor-pointer"
              >
                <option value="">-- Seleccioná una categoría --</option>
                {categories.map(c => <option key={c} value={c}>{c}</option>)}
                <option value="__nueva__">➕ Nueva categoría...</option>
              </select>
              {isNewCat && (
                <input
                  type="text"
                  autoFocus
                  value={newCatValue}
                  onChange={e => {
                    setNewCatValue(e.target.value);
                    setForm(f => ({ ...f, category: e.target.value }));
                  }}
                  placeholder="Ej. Extensiones de Cañas"
                  className="w-full mt-2 bg-background border border-primary/50 rounded-sm px-3 py-2.5 text-xs text-foreground focus:outline-none focus:border-primary"
                />
              )}
            </div>
          </div>
          <div>
            <label className="text-[9px] font-bold tracking-widest text-muted-foreground uppercase block mb-1.5">Código (Opcional)</label>
            <input type="text" value={form.cod || ""} onChange={e => setForm(f => ({ ...f, cod: e.target.value }))} placeholder="Ej. MAN1"
              className="w-full bg-background border border-border rounded-sm px-3 py-2.5 text-xs text-foreground focus:outline-none focus:border-primary" />
          </div>
          <div>
            <label className="text-[9px] font-bold tracking-widest text-muted-foreground uppercase block mb-1.5">Foto del Servicio (Opcional)</label>
            <input type="file" accept="image/*" onChange={handleImageChange}
              className="w-full text-xs text-muted-foreground file:mr-4 file:py-1.5 file:px-3 file:rounded-sm file:border-0 file:text-[10px] file:font-semibold file:bg-primary/10 file:text-primary hover:file:bg-primary/20" />
            {form.imageUrl && (
              <div className="mt-2 relative inline-block">
                <img src={form.imageUrl} className="h-20 w-auto rounded-md object-cover border border-border" />
                {uploadingImage && (
                  <div className="absolute inset-0 flex items-center justify-center bg-background/70 rounded-md">
                    <Loader2 size={16} className="animate-spin text-primary" />
                  </div>
                )}
                <button onClick={() => setForm(f => ({ ...f, imageUrl: null }))} className="absolute -top-2 -right-2 bg-background border border-border hover:bg-red-500 hover:text-white text-muted-foreground p-1 rounded-full transition-colors shadow-sm"><X size={10}/></button>
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[9px] font-bold tracking-widest text-muted-foreground uppercase block mb-1.5">Duración (min)</label>
              <input type="number" value={form.duration} onChange={e => setForm(f => ({ ...f, duration: Number(e.target.value) }))}
                className="w-full bg-background border border-border rounded-sm px-3 py-2.5 text-xs text-foreground focus:outline-none focus:border-primary" />
            </div>
            <div>
              <label className="text-[9px] font-bold tracking-widest text-muted-foreground uppercase block mb-1.5">Precio de Venta ($)</label>
              <div className="relative flex items-center">
                <span className="absolute left-3 text-muted-foreground text-xs font-semibold">$</span>
                <input type="number" value={form.price} onChange={e => setForm(f => ({ ...f, price: Number(e.target.value) }))}
                  className="w-full bg-background border border-border rounded-sm pl-7 pr-3 py-2.5 text-xs text-foreground focus:outline-none focus:border-primary" />
              </div>
            </div>
          </div>

          {/* Recetas / Insumos */}
          <div className="pt-3 border-t border-border/40">
            <div className="flex justify-between items-center mb-2">
              <div>
                <label className="text-[10px] font-bold tracking-widest text-muted-foreground uppercase block">
                  Insumos a descontar automáticamente
                </label>
                <span className="text-[10px] text-muted-foreground">Productos cargados y costo por servicio</span>
              </div>
              <button
                type="button"
                onClick={addRecipe}
                className="text-xs flex items-center gap-1 text-primary hover:text-primary/80 font-medium px-2 py-1 rounded bg-primary/10 transition-colors"
              >
                <Plus size={12}/> Añadir Insumo
              </button>
            </div>

            <div className="space-y-2 mt-2">
              {form.recipes?.map((r, i) => {
                const prod = products.find(p => p.id === r.productId);
                const unitPrice = prod?.price || 0;
                const subtotal = unitPrice * (Number(r.amount) || 0);

                return (
                  <div key={i} className="flex items-center gap-2 p-2 rounded-lg bg-background border border-border/60">
                    <div className="flex-1 min-w-0">
                      <select
                        value={r.productId}
                        onChange={e => updateRecipe(i, 'productId', e.target.value)}
                        className="w-full bg-transparent border-0 text-xs text-foreground focus:outline-none focus:ring-0"
                      >
                        <option value="">-- Seleccioná producto en stock --</option>
                        {products.map(p => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({p.unit}) {p.price ? `- $${p.price.toLocaleString("es-AR")}` : ""}
                          </option>
                        ))}
                      </select>
                      {prod && unitPrice > 0 && (
                        <p className="text-[10px] text-muted-foreground px-1">
                          Costo: ${unitPrice.toLocaleString("es-AR")} por {prod.unit || "unidad"} · Subtotal: <strong className="text-foreground">${subtotal.toLocaleString("es-AR")}</strong>
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[10px] text-muted-foreground">Cant:</span>
                      <input
                        type="number"
                        min="0.01"
                        step="any"
                        placeholder="1"
                        value={r.amount}
                        onChange={e => updateRecipe(i, 'amount', Number(e.target.value))}
                        className="w-16 bg-card border border-border rounded px-2 py-1 text-xs text-center font-medium focus:outline-none focus:border-primary"
                      />
                      <button
                        type="button"
                        onClick={() => removeRecipe(i)}
                        className="text-red-400 hover:text-red-500 p-1 rounded hover:bg-red-500/10 transition-colors"
                        title="Eliminar insumo"
                      >
                        <Trash2 size={13}/>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {(!form.recipes || form.recipes.length === 0) && (
              <p className="text-[11px] text-muted-foreground italic py-2">No se descuenta stock para este servicio.</p>
            )}

            {/* Resumen financiero del servicio: Costo de Insumos vs Rentabilidad Neta */}
            {(form.recipes && form.recipes.length > 0) && (
              <div className="mt-3 p-3 rounded-lg bg-accent/15 border border-border/80 flex items-center justify-between">
                <div>
                  <span className="text-[10px] uppercase font-bold text-muted-foreground block tracking-wider">Costo Insumos</span>
                  <span className="text-sm font-bold text-rose-500">
                    ${totalInsumosCost.toLocaleString("es-AR")}
                  </span>
                </div>
                <div className="text-right">
                  <span className="text-[10px] uppercase font-bold text-muted-foreground block tracking-wider">Rentabilidad Neta</span>
                  <span className={`text-sm font-bold ${netProfit >= 0 ? "text-emerald-500" : "text-rose-500"}`}>
                    ${netProfit.toLocaleString("es-AR")} ({profitMargin}%)
                  </span>
                </div>
              </div>
            )}
          </div>

          {error && <div className="flex items-center gap-2 text-red-400 text-xs bg-red-400/10 border border-red-400/20 rounded-sm px-3 py-2"><AlertCircle size={12} />{error}</div>}
        </div>

        {/* Footer fijo con botones Cancelar y Guardar */}
        <div className="flex justify-end gap-2 px-5 py-3.5 border-t border-border/40 shrink-0 bg-card">
          <button type="button" onClick={onClose} className="text-xs px-4 py-2 rounded-sm border border-border text-muted-foreground hover:text-foreground transition-colors">Cancelar</button>
          <button type="button" onClick={handleSave} disabled={saving} className="flex items-center gap-2 text-xs font-semibold px-4 py-2 rounded-sm bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 transition-colors">
            {saving ? <><Save size={12} className="animate-spin" /> Guardando...</> : "Guardar"}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}

export default function Servicios() {
  const [services, setServices] = useState<Service[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [serviceProducts, setServiceProducts] = useState<{ serviceId: string; productId: string; amount: number }[]>([]);
  const [reports, setReports] = useState<{
    totalRevenue: number;
    paidSales: number;
    averageTicket: number;
    serviceStats: Record<string, { revenue: number, sales: number }>;
  } | null>(null);
  const [activeCategory, setActiveCategory] = useState("Todas");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Service | null>(null);
  const [savedCategories, setSavedCategories] = useState<string[]>([]);

  // Category creation / rename modals
  const [showNewCategoryModal, setShowNewCategoryModal] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");
  const [renamingCategory, setRenamingCategory] = useState<string | null>(null);
  const [renameCategoryValue, setRenameCategoryValue] = useState("");
  const [savingCategory, setSavingCategory] = useState(false);

  // Move services modals
  const [moveTargetCategory, setMoveTargetCategory] = useState<string | null>(null);
  const [selectedToMoveIds, setSelectedToMoveIds] = useState<string[]>([]);
  const [moveSearch, setMoveSearch] = useState("");
  const [movingServices, setMovingServices] = useState(false);
  const [movingSingleService, setMovingSingleService] = useState<Service | null>(null);
  const [singleMoveDest, setSingleMoveDest] = useState("");

  const allCategories = Array.from(
    new Set([...savedCategories, ...services.map(s => s.category).filter(Boolean)])
  );
  const dynamicCategories = ["Todas", ...allCategories];

  const persistCategories = async (nextCategories: string[]) => {
    const clean = Array.from(new Set(nextCategories.map(c => c.trim()).filter(Boolean)));
    setSavedCategories(clean);
    localStorage.setItem("estudiojoha_service_categories", JSON.stringify(clean));
    await fetchAPI("/api/data/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ service_categories: JSON.stringify(clean) }),
    }).catch(() => {});
  };

  useEffect(() => {
    Promise.all([
      fetchAPI("/api/data/services").then(r => r.json()),
      fetchAPI("/api/data/products").then(r => r.json()),
      fetchAPI("/api/data/service-products").then(r => r.json()),
      fetchAPI("/api/data/reports/services-30d").then(r => r.json()),
      fetchAPI("/api/data/settings").then(r => r.json()).catch(() => ({})),
    ])
    .then(([svcs, prods, recipeLinks, reps, settings]) => {
      const svcList = Array.isArray(svcs) ? svcs : [];
      setServices(svcList);
      setProducts(Array.isArray(prods) ? prods : []);
      setServiceProducts(Array.isArray(recipeLinks) ? recipeLinks : []);
      setReports(reps);

      let storedCats: string[] = [];
      try {
        if (settings?.service_categories) {
          const parsed = JSON.parse(settings.service_categories);
          if (Array.isArray(parsed)) storedCats = parsed;
        } else {
          const localCats = localStorage.getItem("estudiojoha_service_categories");
          if (localCats) storedCats = JSON.parse(localCats);
        }
      } catch {}
      const merged = Array.from(new Set([...storedCats, ...svcList.map((s: Service) => s.category).filter(Boolean)]));
      setSavedCategories(merged);
    })
    .catch(console.error)
    .finally(() => setLoading(false));
  }, []);

  const handleSaved = (saved: Service, isNew: boolean) => {
    if (isNew) {
      setServices(prev => [...prev, saved]);
    } else {
      setServices(prev => prev.map(s => s.id === saved.id ? saved : s));
    }
    if (saved.category && !savedCategories.includes(saved.category)) {
      persistCategories([...savedCategories, saved.category]);
    }
    fetchAPI("/api/data/service-products")
      .then(r => r.json())
      .then(data => { if (Array.isArray(data)) setServiceProducts(data); })
      .catch(() => {});
  };

  const handleDelete = async (id: string) => {
    if (!confirm("¿Seguro que querés eliminar este servicio?")) return;
    try {
      await fetchAPI(`/api/data/services/${id}`, { method: "DELETE" });
      setServices(prev => prev.filter(s => s.id !== id));
    } catch {
      alert("Error al eliminar");
    }
  };

  const handleNewServiceInCategory = (category: string) => {
    setEditing({ id: "", name: "", category, duration: 60, price: 0, cod: "", recipes: [] });
  };

  const handleCreateCategory = async () => {
    const trimmed = newCategoryName.trim();
    if (!trimmed) return;
    setSavingCategory(true);
    try {
      if (!allCategories.some(c => c.toLowerCase() === trimmed.toLowerCase())) {
        await persistCategories([...allCategories, trimmed]);
      }
      setActiveCategory(trimmed);
      setNewCategoryName("");
      setShowNewCategoryModal(false);
    } finally {
      setSavingCategory(false);
    }
  };

  const handleRenameCategory = async () => {
    if (!renamingCategory) return;
    const trimmed = renameCategoryValue.trim();
    if (!trimmed || trimmed === renamingCategory) {
      setRenamingCategory(null);
      return;
    }
    setSavingCategory(true);
    try {
      const affectedIds = services.filter(s => s.category === renamingCategory).map(s => s.id);
      if (affectedIds.length > 0) {
        const res = await fetchAPI("/api/data/services/move-category", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ serviceIds: affectedIds, category: trimmed }),
        });
        if (!res.ok) throw new Error();
        setServices(prev => prev.map(s => (s.category === renamingCategory ? { ...s, category: trimmed } : s)));
      }
      const nextCats = allCategories.map(c => (c === renamingCategory ? trimmed : c));
      await persistCategories(nextCats);
      if (activeCategory === renamingCategory) setActiveCategory(trimmed);
      setRenamingCategory(null);
    } catch {
      alert("Error al renombrar la categoría");
    } finally {
      setSavingCategory(false);
    }
  };

  const handleDeleteEmptyCategory = async (cat: string) => {
    const count = services.filter(s => s.category === cat).length;
    if (count > 0) {
      alert("Mové o eliminá los servicios de esta categoría antes de eliminarla.");
      return;
    }
    if (!confirm(`¿Eliminar la categoría vacía "${cat}"?`)) return;
    const nextCats = allCategories.filter(c => c !== cat);
    await persistCategories(nextCats);
    if (activeCategory === cat) setActiveCategory("Todas");
  };

  const openMoveIntoCategory = (cat: string) => {
    setMoveTargetCategory(cat);
    setSelectedToMoveIds([]);
    setMoveSearch("");
  };

  const handleBulkMoveServices = async () => {
    if (!moveTargetCategory || selectedToMoveIds.length === 0) return;
    setMovingServices(true);
    try {
      const res = await fetchAPI("/api/data/services/move-category", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serviceIds: selectedToMoveIds, category: moveTargetCategory }),
      });
      if (!res.ok) throw new Error();
      setServices(prev =>
        prev.map(s => (selectedToMoveIds.includes(s.id) ? { ...s, category: moveTargetCategory } : s))
      );
      setMoveTargetCategory(null);
      setSelectedToMoveIds([]);
    } catch {
      alert("Error al mover los servicios");
    } finally {
      setMovingServices(false);
    }
  };

  const handleSingleMoveService = async () => {
    if (!movingSingleService || !singleMoveDest.trim()) return;
    const targetCat = singleMoveDest.trim();
    if (targetCat === movingSingleService.category) {
      setMovingSingleService(null);
      return;
    }
    setMovingServices(true);
    try {
      const res = await fetchAPI(`/api/data/services/${movingSingleService.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category: targetCat }),
      });
      if (!res.ok) throw new Error();
      setServices(prev =>
        prev.map(s => (s.id === movingSingleService.id ? { ...s, category: targetCat } : s))
      );
      if (!allCategories.includes(targetCat)) {
        await persistCategories([...allCategories, targetCat]);
      }
      setMovingSingleService(null);
    } catch {
      alert("Error al mover el servicio");
    } finally {
      setMovingServices(false);
    }
  };

  const openEditService = (service: Service) => {
    const recipes = serviceProducts
      .filter(sp => sp.serviceId === service.id)
      .map(sp => ({ productId: sp.productId, amount: sp.amount }));
    setEditing({ ...service, recipes });
  };

  const filtered = services.filter(s =>
    (activeCategory === "Todas" || s.category === activeCategory) &&
    s.name.toLowerCase().includes(search.toLowerCase())
  );

  const grouped = filtered.reduce((acc, s) => {
    if (!acc[s.category]) acc[s.category] = [];
    acc[s.category].push(s);
    return acc;
  }, {} as Record<string, typeof services>);

  const visibleCategories = activeCategory === "Todas"
    ? allCategories.filter(cat => !search.trim() || (grouped[cat] && grouped[cat].length > 0))
    : [activeCategory];

  // Calculate top service
  let topServiceId = "";
  let maxRev = -1;
  if (reports && Object.keys(reports.serviceStats).length > 0) {
    for (const [id, stats] of Object.entries(reports.serviceStats)) {
      if (stats.revenue > maxRev) {
        maxRev = stats.revenue;
        topServiceId = id;
      }
    }
  }
  const topServiceName = topServiceId ? services.find(s => s.id === topServiceId)?.name : null;

  return (
    <AdminLayout
      title="Servicios"
      subtitle={`${services.length} activos · ${allCategories.length} categorías`}
      actions={
        <button
          onClick={() => {
            setNewCategoryName("");
            setShowNewCategoryModal(true);
          }}
          className="flex items-center gap-2 bg-primary/20 text-primary text-xs font-semibold px-4 py-2 rounded-full hover:bg-primary/30 transition-colors"
        >
          <FolderPlus size={14} />
          Nueva categoría
        </button>
      }
    >
      {/* Reportes - últimos 30 días */}
      <div className="bg-card/50 border border-border/50 rounded-xl p-6 mb-8 mt-2">
        <h3 className="text-sm font-semibold text-foreground mb-6 flex items-center gap-2">
          <PartyPopper size={16} className="text-muted-foreground opacity-50" />
          Reportes · últimos 30 días
        </h3>
        
        <div className="grid grid-cols-1 md:grid-cols-3 gap-8 mb-8">
          <div className="flex flex-col">
            <span className="text-[10px] uppercase text-muted-foreground tracking-widest mb-3">Facturación total</span>
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-full bg-green-500/10 flex items-center justify-center border border-green-500/20">
                <DollarSign size={14} className="text-green-500" />
              </div>
              <span className="text-xl font-bold text-foreground">
                {reports ? (reports.totalRevenue > 0 ? `$ ${reports.totalRevenue.toLocaleString("es-AR")}` : "0") : "—"}
              </span>
            </div>
          </div>
          
          <div className="flex flex-col border-l border-border/50 pl-8">
            <span className="text-[10px] uppercase text-muted-foreground tracking-widest mb-3">Ventas pagas</span>
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-full bg-blue-500/10 flex items-center justify-center border border-blue-500/20">
                <Activity size={14} className="text-blue-500" />
              </div>
              <span className="text-xl font-bold text-foreground">
                {reports ? reports.paidSales : "0"}
              </span>
            </div>
          </div>

          <div className="flex flex-col border-l border-border/50 pl-8">
            <span className="text-[10px] uppercase text-muted-foreground tracking-widest mb-3">Ticket promedio</span>
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-full bg-purple-500/10 flex items-center justify-center border border-purple-500/20">
                <DollarSign size={14} className="text-purple-500" />
              </div>
              <span className="text-xl font-bold text-foreground">
                {reports ? (reports.averageTicket > 0 ? `$ ${reports.averageTicket.toLocaleString("es-AR")}` : "—") : "—"}
              </span>
            </div>
          </div>
        </div>

        <div className="border-t border-border/50 pt-6">
          <span className="text-[10px] uppercase text-muted-foreground tracking-widest mb-3 block">Top servicios por facturación</span>
          <p className="text-sm font-semibold text-foreground">
            {topServiceName ? topServiceName : <span className="text-xs font-normal text-muted-foreground/80">Todavía no hay ventas pagas en los últimos 30 días.</span>}
          </p>
        </div>
      </div>

      {/* Categorías y Buscador */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[10px] uppercase text-muted-foreground tracking-widest font-semibold mr-1">Categoría</span>
          {dynamicCategories.map(cat => {
            const count = cat === "Todas" ? services.length : services.filter(s => s.category === cat).length;
            return (
              <button
                key={cat}
                onClick={() => setActiveCategory(cat)}
                className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-[11px] font-medium transition-all border ${
                  activeCategory === cat
                    ? "bg-primary/20 border-primary/50 text-primary"
                    : "bg-card/50 border-border text-muted-foreground hover:border-primary/30"
                }`}
              >
                {cat} · {count}
              </button>
            );
          })}
        </div>
        <div className="relative w-full md:w-64">
          <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Buscar servicio..."
            className="w-full bg-card border border-border rounded-full pl-8 pr-3 py-1.5 text-xs text-foreground focus:outline-none focus:border-primary"
          />
        </div>
      </div>

      {/* Listado de Servicios agrupado por Categoría */}
      {loading ? (
        <div className="py-16 text-center text-sm text-muted-foreground">Cargando servicios...</div>
      ) : visibleCategories.length === 0 ? (
        <div className="py-16 text-center text-sm text-muted-foreground">
          No se encontraron categorías ni servicios
        </div>
      ) : (
        <div className="space-y-6">
          {visibleCategories.map(cat => {
            const catServices = grouped[cat] || [];
            const CatIcon = CATEGORY_ICONS[cat] || CATEGORY_ICONS.default;
            return (
              <div key={cat} className="bg-card/40 border border-border/60 rounded-2xl p-4 sm:p-5">
                {/* Encabezado de la categoría */}
                <div className="flex flex-wrap items-center justify-between gap-3 pb-4 mb-4 border-b border-border/40">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-primary/15 border border-primary/25 flex items-center justify-center text-primary">
                      <CatIcon size={15} />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-bold text-foreground">{cat}</h3>
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
                          {catServices.length} {catServices.length === 1 ? "servicio" : "servicios"}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingCategory(cat);
                            setRenameCategoryValue(cat);
                          }}
                          className="text-muted-foreground hover:text-primary p-1 rounded transition-colors"
                          title="Renombrar categoría"
                        >
                          <Edit2 size={11} />
                        </button>
                        {services.filter(s => s.category === cat).length === 0 && (
                          <button
                            type="button"
                            onClick={() => handleDeleteEmptyCategory(cat)}
                            className="text-muted-foreground hover:text-red-400 p-1 rounded transition-colors"
                            title="Eliminar categoría vacía"
                          >
                            <Trash2 size={11} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openMoveIntoCategory(cat)}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-border bg-background/80 hover:border-primary/40 hover:text-primary text-xs font-medium text-muted-foreground transition-colors"
                    >
                      <ArrowRightLeft size={12} />
                      Mover servicios aquí
                    </button>
                    <button
                      type="button"
                      onClick={() => handleNewServiceInCategory(cat)}
                      className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-semibold transition-colors"
                    >
                      <Plus size={13} />
                      Agregar servicio
                    </button>
                  </div>
                </div>

                {catServices.length === 0 ? (
                  <div className="py-8 text-center border border-dashed border-border/60 rounded-xl bg-background/30">
                    <p className="text-xs text-muted-foreground mb-3">
                      Todavía no hay servicios en <strong className="text-foreground">{cat}</strong>.
                    </p>
                    <div className="flex flex-wrap justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleNewServiceInCategory(cat)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-primary/15 text-primary hover:bg-primary/25 text-xs font-semibold transition-colors"
                      >
                        <Plus size={12} /> Crear nuevo servicio
                      </button>
                      <button
                        type="button"
                        onClick={() => openMoveIntoCategory(cat)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-border bg-card hover:border-primary/40 text-xs font-medium text-foreground transition-colors"
                      >
                        <ArrowRightLeft size={12} /> Traer servicios existentes
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
                    {catServices.map((service, i) => {
                      const Icon = CATEGORY_ICONS[service.category] || CATEGORY_ICONS.default;
                      const stats = reports?.serviceStats[service.id] || { revenue: 0, sales: 0 };

                      return (
                        <motion.div
                          key={service.id}
                          initial={{ opacity: 0, y: 10 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ delay: i * 0.03 }}
                          className="bg-card border border-border/50 rounded-xl overflow-hidden flex flex-col"
                        >
                          {/* Header Color Block */}
                          {service.imageUrl ? (
                            <div className="h-32 bg-cover bg-center border-b border-border/50" style={{ backgroundImage: `url(${service.imageUrl})` }} />
                          ) : (
                            <div className="h-32 bg-gradient-to-br from-primary/80 to-primary/40 flex items-center justify-center">
                              <Icon size={24} className="text-white/80" />
                            </div>
                          )}

                          {/* Content */}
                          <div className="p-5 flex flex-col flex-1">
                            <div className="flex items-center gap-2 mb-2">
                              <div className="w-2 h-2 rounded-full bg-primary" />
                              <h4 className="text-sm font-bold text-foreground">{service.name}</h4>
                            </div>
                            <p className="text-xs text-muted-foreground mb-3">
                              {service.duration} min · ${service.price.toLocaleString("es-AR")} · {service.category}
                            </p>

                            {/* Resumen de Insumos Cargados y Rentabilidad */}
                            {(() => {
                              const linkedRecipes = serviceProducts.filter(sp => sp.serviceId === service.id);
                              const insumosCost = linkedRecipes.reduce((sum, sp) => {
                                const prod = products.find(p => p.id === sp.productId);
                                return sum + ((prod?.price || 0) * (sp.amount || 0));
                              }, 0);
                              const netProfit = service.price - insumosCost;
                              const margin = service.price > 0 ? Math.round((netProfit / service.price) * 100) : 0;

                              return (
                                <div className="mb-4 p-2.5 rounded-lg bg-accent/10 border border-border/50 text-[11px] space-y-1">
                                  <div className="flex items-center justify-between text-muted-foreground">
                                    <span>📦 Insumos cargados:</span>
                                    <span className="font-medium text-foreground">
                                      {linkedRecipes.length > 0 ? `${linkedRecipes.length} prod. ($${insumosCost.toLocaleString("es-AR")})` : "0 (sin costo)"}
                                    </span>
                                  </div>
                                  <div className="flex items-center justify-between font-semibold">
                                    <span className="text-muted-foreground">Rentabilidad estimada:</span>
                                    <span className={netProfit >= 0 ? "text-emerald-500 font-bold" : "text-rose-500 font-bold"}>
                                      ${netProfit.toLocaleString("es-AR")} ({margin}%)
                                    </span>
                                  </div>
                                </div>
                              );
                            })()}

                            {/* Stats */}
                            <div className="flex items-center justify-between mt-auto pt-4 border-t border-border/40">
                              <div className="flex flex-col">
                                <span className="text-[9px] uppercase text-muted-foreground tracking-wider mb-1">30D · Facturación</span>
                                <span className="text-sm font-semibold text-foreground">
                                  {stats.revenue > 0 ? `$ ${stats.revenue.toLocaleString("es-AR")}` : "—"}
                                </span>
                              </div>
                              <div className="flex flex-col text-right">
                                <span className="text-[9px] uppercase text-muted-foreground tracking-wider mb-1">Ventas</span>
                                <span className="text-sm font-semibold text-foreground">
                                  {stats.sales}
                                </span>
                              </div>
                            </div>

                            {/* Actions */}
                            <div className="flex items-center gap-2 mt-5">
                              <button onClick={() => openEditService(service)} className="flex-1 flex items-center justify-center gap-1.5 bg-background border border-border/50 hover:bg-accent/5 transition-colors py-2 rounded-lg text-xs font-semibold text-foreground">
                                <Edit2 size={12} /> Editar
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setMovingSingleService(service);
                                  setSingleMoveDest(allCategories.find(c => c !== service.category) || service.category);
                                }}
                                className="flex items-center justify-center gap-1.5 bg-background border border-border/50 hover:border-primary/40 hover:text-primary transition-colors px-3 py-2 rounded-lg text-xs font-semibold text-muted-foreground"
                                title="Mover a otra categoría"
                              >
                                <ArrowRightLeft size={12} /> Mover
                              </button>
                              <button onClick={() => handleDelete(service.id)} className="flex items-center justify-center gap-2 bg-background border border-border/50 hover:bg-red-500/10 hover:text-red-400 hover:border-red-500/20 transition-colors px-3 py-2 rounded-lg text-xs font-semibold text-muted-foreground">
                                <Trash2 size={12} />
                              </button>
                            </div>
                          </div>
                        </motion.div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <AnimatePresence>
        {editing && <ServiceModal service={editing} categories={allCategories} products={products} onClose={() => setEditing(null)} onSave={handleSaved} />}
      </AnimatePresence>

      {/* Modal: Nueva categoría */}
      <AnimatePresence>
        {showNewCategoryModal && (
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-background/80 backdrop-blur-sm"
          >
            <motion.div
              initial={{ scale: 0.96, y: 8 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
              className="bg-card border border-border shadow-2xl rounded-xl w-full max-w-md overflow-hidden"
            >
              <div className="flex items-center justify-between px-5 py-4 border-b border-border/40">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">Nueva categoría</h3>
                  <p className="text-[11px] text-muted-foreground">Creá una categoría para agrupar o mover servicios</p>
                </div>
                <button type="button" onClick={() => setShowNewCategoryModal(false)} className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground">
                  <X size={16} />
                </button>
              </div>
              <div className="p-5 space-y-4">
                <div>
                  <label className="text-[9px] font-bold tracking-widest text-muted-foreground uppercase block mb-1.5">Nombre de la categoría *</label>
                  <input
                    type="text"
                    autoFocus
                    value={newCategoryName}
                    onChange={e => setNewCategoryName(e.target.value)}
                    onKeyDown={e => { if (e.key === "Enter") handleCreateCategory(); }}
                    placeholder="Ej: Cejas, Pies, Uñas..."
                    className="w-full bg-background border border-border rounded-sm px-3 py-2.5 text-xs text-foreground focus:outline-none focus:border-primary"
                  />
                </div>
                <div>
                  <span className="text-[10px] text-muted-foreground block mb-2">Sugerencias rápidas:</span>
                  <div className="flex flex-wrap gap-1.5">
                    {["Cejas", "Pies", "Uñas", "Pestañas", "Facial", "Depilación"].map(sug => (
                      <button
                        key={sug}
                        type="button"
                        onClick={() => setNewCategoryName(sug)}
                        className="px-2.5 py-1 rounded-full text-[11px] border border-border bg-background hover:border-primary/50 hover:text-primary transition-colors"
                      >
                        {sug}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div className="flex justify-end gap-2 px-5 py-3.5 border-t border-border/40">
                <button type="button" onClick={() => setShowNewCategoryModal(false)} className="text-xs px-4 py-2 rounded-sm border border-border text-muted-foreground hover:text-foreground">
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={!newCategoryName.trim() || savingCategory}
                  onClick={handleCreateCategory}
                  className="text-xs font-semibold px-4 py-2 rounded-sm bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                >
                  {savingCategory ? "Creando..." : "Crear categoría"}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Modal: Renombrar categoría */}
      <AnimatePresence>
        {renamingCategory && (
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-background/80 backdrop-blur-sm"
          >
            <motion.div
              initial={{ scale: 0.96, y: 8 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
              className="bg-card border border-border shadow-2xl rounded-xl w-full max-w-sm overflow-hidden"
            >
              <div className="flex items-center justify-between px-5 py-4 border-b border-border/40">
                <h3 className="text-sm font-semibold text-foreground">Renombrar categoría</h3>
                <button type="button" onClick={() => setRenamingCategory(null)} className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground">
                  <X size={16} />
                </button>
              </div>
              <div className="p-5">
                <label className="text-[9px] font-bold tracking-widest text-muted-foreground uppercase block mb-1.5">Nuevo nombre</label>
                <input
                  type="text"
                  autoFocus
                  value={renameCategoryValue}
                  onChange={e => setRenameCategoryValue(e.target.value)}
                  onKeyDown={e => { if (e.key === "Enter") handleRenameCategory(); }}
                  className="w-full bg-background border border-border rounded-sm px-3 py-2.5 text-xs text-foreground focus:outline-none focus:border-primary"
                />
              </div>
              <div className="flex justify-end gap-2 px-5 py-3.5 border-t border-border/40">
                <button type="button" onClick={() => setRenamingCategory(null)} className="text-xs px-4 py-2 rounded-sm border border-border text-muted-foreground">
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={!renameCategoryValue.trim() || savingCategory}
                  onClick={handleRenameCategory}
                  className="text-xs font-semibold px-4 py-2 rounded-sm bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                >
                  {savingCategory ? "Guardando..." : "Guardar"}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Modal: Mover múltiples servicios hacia una categoría */}
      <AnimatePresence>
        {moveTargetCategory && (
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-background/80 backdrop-blur-sm"
          >
            <motion.div
              initial={{ scale: 0.96, y: 8 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
              className="bg-card border border-border shadow-2xl rounded-xl w-full max-w-lg max-h-[85vh] flex flex-col overflow-hidden"
            >
              <div className="flex items-center justify-between px-5 py-4 border-b border-border/40 shrink-0">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">Mover servicios a &quot;{moveTargetCategory}&quot;</h3>
                  <p className="text-[11px] text-muted-foreground">Seleccioná los servicios cargados que querés pasar a esta categoría</p>
                </div>
                <button type="button" onClick={() => setMoveTargetCategory(null)} className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground">
                  <X size={16} />
                </button>
              </div>
              <div className="p-4 border-b border-border/40 shrink-0">
                <div className="relative">
                  <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                  <input
                    type="text"
                    value={moveSearch}
                    onChange={e => setMoveSearch(e.target.value)}
                    placeholder="Buscar por nombre o categoría actual..."
                    className="w-full bg-background border border-border rounded-sm pl-8 pr-3 py-2 text-xs text-foreground focus:outline-none focus:border-primary"
                  />
                </div>
              </div>
              <div className="p-4 overflow-y-auto flex-1 space-y-2">
                {(() => {
                  const candidates = services.filter(s => {
                    if (s.category === moveTargetCategory) return false;
                    if (!moveSearch.trim()) return true;
                    const q = moveSearch.toLowerCase();
                    return s.name.toLowerCase().includes(q) || s.category.toLowerCase().includes(q);
                  });
                  if (candidates.length === 0) {
                    return (
                      <p className="text-xs text-muted-foreground text-center py-8">
                        No hay otros servicios disponibles para mover.
                      </p>
                    );
                  }
                  return candidates.map(s => {
                    const checked = selectedToMoveIds.includes(s.id);
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => {
                          setSelectedToMoveIds(prev =>
                            prev.includes(s.id) ? prev.filter(id => id !== s.id) : [...prev, s.id]
                          );
                        }}
                        className={`w-full flex items-center justify-between p-3 rounded-lg border text-left transition-colors ${
                          checked ? "border-primary bg-primary/10" : "border-border/60 bg-background hover:border-primary/40"
                        }`}
                      >
                        <div className="min-w-0 pr-3">
                          <p className="text-xs font-semibold text-foreground truncate">{s.name}</p>
                          <p className="text-[10px] text-muted-foreground mt-0.5">
                            Categoría actual: <strong>{s.category}</strong> · ${s.price.toLocaleString("es-AR")}
                          </p>
                        </div>
                        <div className={`w-5 h-5 rounded border flex items-center justify-center shrink-0 ${
                          checked ? "bg-primary border-primary text-primary-foreground" : "border-muted-foreground/40"
                        }`}>
                          {checked && <Check size={12} />}
                        </div>
                      </button>
                    );
                  });
                })()}
              </div>
              <div className="flex items-center justify-between gap-2 px-5 py-3.5 border-t border-border/40 shrink-0">
                <span className="text-[11px] text-muted-foreground">
                  {selectedToMoveIds.length} seleccionado(s)
                </span>
                <div className="flex gap-2">
                  <button type="button" onClick={() => setMoveTargetCategory(null)} className="text-xs px-4 py-2 rounded-sm border border-border text-muted-foreground">
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={selectedToMoveIds.length === 0 || movingServices}
                    onClick={handleBulkMoveServices}
                    className="text-xs font-semibold px-4 py-2 rounded-sm bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                  >
                    {movingServices ? "Moviendo..." : "Mover seleccionados"}
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Modal: Mover un servicio individual */}
      <AnimatePresence>
        {movingSingleService && (
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-background/80 backdrop-blur-sm"
          >
            <motion.div
              initial={{ scale: 0.96, y: 8 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.96, y: 8 }}
              className="bg-card border border-border shadow-2xl rounded-xl w-full max-w-sm overflow-hidden"
            >
              <div className="flex items-center justify-between px-5 py-4 border-b border-border/40">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">Mover servicio</h3>
                  <p className="text-[11px] text-muted-foreground truncate max-w-[240px]">{movingSingleService.name}</p>
                </div>
                <button type="button" onClick={() => setMovingSingleService(null)} className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground">
                  <X size={16} />
                </button>
              </div>
              <div className="p-5 space-y-3">
                <p className="text-[11px] text-muted-foreground">
                  Categoría actual: <strong className="text-foreground">{movingSingleService.category}</strong>
                </p>
                <div>
                  <label className="text-[9px] font-bold tracking-widest text-muted-foreground uppercase block mb-1.5">Mover a categoría *</label>
                  <select
                    value={singleMoveDest}
                    onChange={e => setSingleMoveDest(e.target.value)}
                    className="w-full bg-background border border-border rounded-sm px-3 py-2.5 text-xs text-foreground focus:outline-none focus:border-primary"
                  >
                    {allCategories.map(c => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="flex justify-end gap-2 px-5 py-3.5 border-t border-border/40">
                <button type="button" onClick={() => setMovingSingleService(null)} className="text-xs px-4 py-2 rounded-sm border border-border text-muted-foreground">
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={!singleMoveDest || singleMoveDest === movingSingleService.category || movingServices}
                  onClick={handleSingleMoveService}
                  className="text-xs font-semibold px-4 py-2 rounded-sm bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                >
                  {movingServices ? "Moviendo..." : "Mover"}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </AdminLayout>
  );
}
