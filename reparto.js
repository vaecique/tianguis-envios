import { auth, db } from "./firebase-config.js";
import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  collection, doc, getDoc, getDocs, setDoc, updateDoc, query, where, onSnapshot, serverTimestamp
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";

// ============================================
// ESTADO GLOBAL
// ============================================
let usuarioActual = null;
let perfilActual = null;
let estaConectado = false;
let vehiculo = "moto"; // moto | bici
let vehiculoRegistro = "moto";
let miPos = { lat: 21.00728, lng: -89.70592 }; // Caucel por defecto

let mapa = null;
let marcadorMoto = null;
let marcadorTienda = null;
let marcadorCliente = null;
let watchId = null;

let enviosDisponibles = [];
let viajeActivo = null;
let viajeEnCola = null;
let ofertaEncadenadaActual = null;
let ofertasOmitidas = new Set();

let unsubDisponibles = null;
let unsubMisViajes = null;
let ultimoCalculoRuta = 0;

// ============================================
// LOGIN Y REGISTRO DE REPARTIDORES
// ============================================
function usuarioAEmail(u) {
  return `${u.trim().toLowerCase().replace(/[^a-z0-9._-]/g, "")}@tianguis.app`;
}

// Toggle entre Iniciar sesión y Registrarme
document.getElementById("btn-tab-login").onclick = () => {
  document.getElementById("btn-tab-login").classList.add("activo");
  document.getElementById("btn-tab-registro").classList.remove("activo");
  document.getElementById("form-login").style.display = "block";
  document.getElementById("form-registro").style.display = "none";
};

document.getElementById("btn-tab-registro").onclick = () => {
  document.getElementById("btn-tab-registro").classList.add("activo");
  document.getElementById("btn-tab-login").classList.remove("activo");
  document.getElementById("form-registro").style.display = "block";
  document.getElementById("form-login").style.display = "none";
};

// Selector de vehículo en registro
document.querySelectorAll(".vehiculo-opt").forEach(btn => {
  btn.onclick = () => {
    vehiculoRegistro = btn.dataset.vehiculo;
    document.querySelectorAll(".vehiculo-opt").forEach(b => b.classList.toggle("activa", b === btn));
    document.getElementById("bloque-moto-docs").style.display = vehiculoRegistro === "moto" ? "block" : "none";
  };
});

function comprimirFotoDoc(archivo, maxLado = 600, calidad = 0.65) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(archivo);
    const img = new Image();
    img.onload = () => {
      let w = img.naturalWidth, h = img.naturalHeight;
      if (w > maxLado || h > maxLado) {
        if (w >= h) { h = Math.round(h * (maxLado / w)); w = maxLado; }
        else { w = Math.round(w * (maxLado / h)); h = maxLado; }
      }
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      c.getContext("2d").drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL("image/jpeg", calidad));
    };
    img.onerror = reject;
    img.src = url;
  });
}

document.getElementById("form-login").onsubmit = async (e) => {
  e.preventDefault();
  const errEl = document.getElementById("login-error");
  errEl.style.display = "none";
  const u = document.getElementById("login-usuario").value.trim();
  const p = document.getElementById("login-password").value;
  try {
    await signInWithEmailAndPassword(auth, usuarioAEmail(u), p);
  } catch {
    errEl.textContent = "Usuario o contraseña incorrectos.";
    errEl.style.display = "block";
  }
};

document.getElementById("form-registro").onsubmit = async (e) => {
  e.preventDefault();
  const errEl = document.getElementById("reg-error");
  const okEl = document.getElementById("reg-ok");
  const btn = document.getElementById("btn-enviar-reg");
  errEl.style.display = "none";
  okEl.style.display = "none";

  const u = document.getElementById("reg-usuario").value.trim();
  const nombreLegal = document.getElementById("reg-nombre-legal").value.trim();
  const curp = document.getElementById("reg-curp").value.trim().toUpperCase();
  const tel = document.getElementById("reg-telefono").value.replace(/\D/g, "");
  const p = document.getElementById("reg-password").value;
  const placas = document.getElementById("reg-placas").value.trim().toUpperCase();

  const fIneF = document.getElementById("reg-ine-frente").files[0];
  const fIneR = document.getElementById("reg-ine-reverso").files[0];
  const fSelfie = document.getElementById("reg-selfie-ine").files[0];
  const fLic = document.getElementById("reg-licencia").files[0];

  const regexCurp = /^[A-Z]{4}\d{6}[HM][A-Z]{5}[A-Z0-9]\d$/;
  if (u.length < 3) { errEl.textContent = "El usuario debe tener mínimo 3 letras."; errEl.style.display = "block"; return; }
  if (nombreLegal.length < 6) { errEl.textContent = "Escribe tu nombre completo tal como aparece en tu INE."; errEl.style.display = "block"; return; }
  if (!regexCurp.test(curp)) { errEl.textContent = "La CURP no tiene un formato válido (18 caracteres)."; errEl.style.display = "block"; return; }
  if (tel.length !== 10) { errEl.textContent = "Escribe un número de WhatsApp válido (10 dígitos)."; errEl.style.display = "block"; return; }
  if (p.length < 6) { errEl.textContent = "La contraseña debe tener al menos 6 caracteres."; errEl.style.display = "block"; return; }
  if (!fIneF || !fIneR || !fSelfie) { errEl.textContent = "Sube las fotos de tu INE (frente y reverso) y tu selfie sosteniéndola."; errEl.style.display = "block"; return; }
  if (vehiculoRegistro === "moto" && (!placas || !fLic)) {
    errEl.textContent = "Para repartir en moto es obligatorio ingresar placas y foto de tu licencia vigente.";
    errEl.style.display = "block";
    return;
  }

  btn.disabled = true;
  btn.textContent = "Subiendo documentos...";

  try {
    const cred = await createUserWithEmailAndPassword(auth, usuarioAEmail(u), p);

    // Verificar que la CURP no esté ya registrada en otra cuenta
    const dupSnap = await getDocs(query(collection(db, "usuarios"), where("curp", "==", curp)));
    if (!dupSnap.empty) {
      await cred.user.delete();
      errEl.textContent = "Esta CURP ya está registrada en otra cuenta. No se permiten cuentas duplicadas.";
      errEl.style.display = "block";
      return;
    }

    const [ineFrente, ineReverso, selfieIne] = await Promise.all([
      comprimirFotoDoc(fIneF),
      comprimirFotoDoc(fIneR),
      comprimirFotoDoc(fSelfie)
    ]);
    const licencia = vehiculoRegistro === "moto" && fLic ? await comprimirFotoDoc(fLic) : null;

    await setDoc(doc(db, "usuarios", cred.user.uid), {
      nombreUsuario: u,
      nombreLegal,
      curp,
      celular: tel,
      vehiculo: vehiculoRegistro,
      expediente: {
        placas: vehiculoRegistro === "moto" ? placas : "",
        ineFrente,
        ineReverso,
        selfieIne,
        licencia
      },
      favoritos: [],
      roles: { comprador: true, vendedor: false, repartidor: "pendiente" },
      creadoEn: serverTimestamp()
    });

    await signOut(auth);
    document.getElementById("form-registro").reset();
    okEl.textContent = "✓ Solicitud y documentos enviados. Te avisaremos por WhatsApp en cuanto quede aprobada tu cuenta.";
    okEl.style.display = "block";
  } catch (err) {
    errEl.textContent = err.code === "auth/email-already-in-use"
      ? "Ese usuario ya existe. Si ya tienes cuenta en Tianguis, pide que te activen como repartidor."
      : "Error al enviar solicitud. Intenta de nuevo.";
    errEl.style.display = "block";
  } finally {
    btn.disabled = false;
    btn.textContent = "Enviar solicitud";
  }
};

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    usuarioActual = null;
    detenerTodo();
    document.getElementById("vista-login").style.display = "flex";
    document.getElementById("vista-app").style.display = "none";
    return;
  }

  const snap = await getDoc(doc(db, "usuarios", user.uid));
  const perfil = snap.exists() ? snap.data() : null;
  const estadoRep = perfil?.roles?.repartidor;

  if (estadoRep !== true) {
    await signOut(auth);
    const errEl = document.getElementById("login-error");
    errEl.textContent = estadoRep === "pendiente"
      ? "Tu solicitud de repartidor sigue en revisión. Te avisaremos por WhatsApp al aprobarla."
      : "Esta cuenta no está autorizada como repartidor.";
    errEl.style.display = "block";
    return;
  }

  usuarioActual = user;
  perfilActual = perfil;
  vehiculo = perfil.vehiculo || "moto";
  document.getElementById("btn-vehiculo").textContent = vehiculo === "moto" ? "🏍️ Moto" : "🚲 Bici";

  document.getElementById("vista-login").style.display = "none";
  document.getElementById("vista-app").style.display = "block";
  inicializarMapa();
  iniciarGPS();
  escucharMisViajes();
});

document.getElementById("btn-perfil").onclick = () => {
  document.getElementById("perfil-rep-usuario").textContent = `@${perfilActual?.nombreUsuario || "Repartidor"}`;
  document.getElementById("perfil-rep-datos").innerHTML =
    `📞 ${perfilActual?.celular || "Sin teléfono"}<br>Vehículo actual: ${vehiculo === "moto" ? "🏍️ Moto" : "🚲 Bici"}`;
  document.getElementById("modal-perfil-rep").style.display = "flex";
};
document.getElementById("btn-cerrar-perfil-rep").onclick = () => {
  document.getElementById("modal-perfil-rep").style.display = "none";
};
document.getElementById("btn-salir").onclick = () => {
  if (!confirm("¿Seguro que quieres cerrar sesión?")) return;
  document.getElementById("modal-perfil-rep").style.display = "none";
  signOut(auth);
};

async function sincronizarPedidoChat(pedidoId, envioEstado, ultimoMensaje) {
  if (!pedidoId) return;
  try {
    await updateDoc(doc(db, "pedidos", pedidoId), {
      envioEstado,
      ultimoMensaje,
      actualizadoEn: serverTimestamp()
    });
  } catch (e) {
    console.warn("No se pudo sincronizar con pedido:", e);
  }
}

// ============================================
// MAPA Y GPS EN TIEMPO REAL
// ============================================
function inicializarMapa() {
  if (mapa) return;
  mapa = new maplibregl.Map({
    container: "mapa-reparto",
    style: "https://tiles.openfreemap.org/styles/liberty",
    center: [miPos.lng, miPos.lat],
    zoom: 14
  });

  mapa.on("load", () => {
    mapa.addSource("ruta-activa", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] }
    });
    mapa.addLayer({
      id: "ruta-linea",
      type: "line",
      source: "ruta-activa",
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": "#C1440E", "line-width": 6, "line-opacity": 0.9 }
    });

    const elMoto = document.createElement("div");
    elMoto.className = "marcador-moto";
    elMoto.textContent = "🏍️";
    marcadorMoto = new maplibregl.Marker({ element: elMoto }).setLngLat([miPos.lng, miPos.lat]).addTo(mapa);
  });
}

function iniciarGPS() {
  if (!navigator.geolocation || watchId) return;
  watchId = navigator.geolocation.watchPosition(
    (pos) => {
      miPos = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      marcadorMoto?.setLngLat([miPos.lng, miPos.lat]);
      document.getElementById("gps-status-txt").textContent = "GPS en vivo";
      if (viajeActivo && Date.now() - ultimoCalculoRuta > 12000) {
        actualizarRutaEnMapa();
      }
    },
    () => { document.getElementById("gps-status-txt").textContent = "Activa tu GPS"; },
    { enableHighAccuracy: true, maximumAge: 4000, timeout: 10000 }
  );
}

document.getElementById("btn-centrar-gps").onclick = () => {
  mapa?.flyTo({ center: [miPos.lng, miPos.lat], zoom: 16 });
};

// ============================================
// CONTROLES: CONECTADO / VEHÍCULO
// ============================================
document.getElementById("btn-vehiculo").onclick = () => {
  vehiculo = vehiculo === "moto" ? "bici" : "moto";
  document.getElementById("btn-vehiculo").textContent = vehiculo === "moto" ? "🏍️ Moto" : "🚲 Bici";
  if (marcadorMoto) marcadorMoto.getElement().textContent = vehiculo === "moto" ? "🏍️" : "🚲";
  if (viajeActivo) actualizarRutaEnMapa(true);
  else if (estaConectado) dibujarDisponibles();
};

document.getElementById("btn-estado-online").onclick = () => {
  estaConectado = !estaConectado;
  const btn = document.getElementById("btn-estado-online");
  btn.textContent = estaConectado ? "● Conectado" : "● Desconectado";
  btn.classList.toggle("online", estaConectado);
  btn.classList.toggle("offline", !estaConectado);

  if (estaConectado) {
    escucharDisponibles();
  } else {
    if (unsubDisponibles) { unsubDisponibles(); unsubDisponibles = null; }
    enviosDisponibles = [];
  }
  actualizarUI();
};

// ============================================
// ESCUCHA EN TIEMPO REAL DE ENVÍOS (FIRESTORE)
// ============================================
function escucharDisponibles() {
  if (unsubDisponibles) unsubDisponibles();
  const q = query(collection(db, "envios"), where("estado", "==", "listo_recoger"));
  unsubDisponibles = onSnapshot(q, (snap) => {
    enviosDisponibles = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(e => !e.repartidorUid);
    dibujarDisponibles();
    revisarOfertaEncadenada();
  });
}

function escucharMisViajes() {
  if (unsubMisViajes) unsubMisViajes();
  const q = query(collection(db, "envios"), where("repartidorUid", "==", usuarioActual.uid));
  unsubMisViajes = onSnapshot(q, (snap) => {
    const activos = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(e => e.estado === "asignado" || e.estado === "en_camino");

    // El primero que no esté en cola es el viaje activo; si hay un segundo, es el encadenado
    const principal = activos.find(e => !e.enCola) || activos[0] || null;
    const siguiente = activos.find(e => principal && e.id !== principal.id) || null;

    const cambioViaje = principal?.id !== viajeActivo?.id || principal?.estado !== viajeActivo?.estado;
    viajeActivo = principal;
    viajeEnCola = siguiente;

    actualizarUI();
    if (viajeActivo && cambioViaje) actualizarRutaEnMapa(true);
    if (!viajeActivo) limpiarRutaMapa();
  });
}

// ============================================
// RUTA EN TIEMPO REAL DENTRO DE LA APP (OSRM)
// ============================================
async function actualizarRutaEnMapa(forzarZoom = false) {
  if (!viajeActivo || !mapa) return;
  ultimoCalculoRuta = Date.now();

  const yendoATienda = viajeActivo.estado === "asignado";
  const destino = yendoATienda ? viajeActivo.origen : viajeActivo.destino;
  if (!destino?.lat || !destino?.lng) return;

  // Marcadores de tienda y cliente
  marcadorTienda?.remove(); marcadorCliente?.remove();
  if (viajeActivo.origen?.lat) {
    const elT = document.createElement("div"); elT.className = "marcador-punto"; elT.textContent = "🏪";
    marcadorTienda = new maplibregl.Marker({ element: elT }).setLngLat([viajeActivo.origen.lng, viajeActivo.origen.lat]).addTo(mapa);
  }
  if (viajeActivo.destino?.lat) {
    const elC = document.createElement("div"); elC.className = "marcador-punto"; elC.textContent = "📍";
    marcadorCliente = new maplibregl.Marker({ element: elC }).setLngLat([viajeActivo.destino.lng, viajeActivo.destino.lat]).addTo(mapa);
  }

  const perfilOSRM = vehiculo === "bici" ? "cycling" : "driving";
  const url = `https://router.project-osrm.org/route/v1/${perfilOSRM}/${miPos.lng},${miPos.lat};${destino.lng},${destino.lat}?overview=full&geometries=geojson&steps=true`;

  try {
    const resp = await fetch(url);
    const data = await resp.json();
    const ruta = data.routes?.[0];
    if (!ruta) return;

    mapa.getSource("ruta-activa")?.setData({
      type: "Feature",
      geometry: ruta.geometry
    });

    const minutos = Math.max(1, Math.round(ruta.duration / 60));
    const km = (ruta.distance / 1000).toFixed(1);
    const paso = ruta.legs?.[0]?.steps?.[1] || ruta.legs?.[0]?.steps?.[0];
    const calle = paso?.name ? `hacia ${paso.name}` : (yendoATienda ? "hacia la tienda" : "hacia el cliente");

    document.getElementById("banner-nav").style.display = "flex";
    document.getElementById("nav-instruccion").textContent = `${yendoATienda ? "Ir a tienda" : "Entregar"} ${calle}`;
    document.getElementById("nav-meta").textContent = `${minutos} min · ${km} km`;

    if (forzarZoom) {
      const bounds = new maplibregl.LngLatBounds([miPos.lng, miPos.lat], [destino.lng, destino.lat]);
      mapa.fitBounds(bounds, { padding: { top: 150, bottom: 340, left: 40, right: 40 } });
    }

    // Si estamos entregando (en_camino) y faltan <= 5 minutos, activar radar de viaje encadenado
    if (viajeActivo.estado === "en_camino" && minutos <= 5 && !viajeEnCola) {
      revisarOfertaEncadenada(true);
    } else {
      document.getElementById("oferta-encadenada").style.display = "none";
    }
  } catch (err) {
    console.error("Error OSRM:", err);
  }
}

function limpiarRutaMapa() {
  mapa?.getSource("ruta-activa")?.setData({ type: "FeatureCollection", features: [] });
  marcadorTienda?.remove(); marcadorCliente?.remove();
  document.getElementById("banner-nav").style.display = "none";
  document.getElementById("oferta-encadenada").style.display = "none";
}

// ============================================
// VIAJES ENCADENADOS (<= 5 MIN DE TERMINAR)
// ============================================
function revisarOfertaEncadenada(permitido = false) {
  if (!permitido || !viajeActivo || viajeActivo.estado !== "en_camino" || viajeEnCola || !estaConectado) return;
  const candidato = obtenerDisponiblesPorVehiculo().find(e => !ofertasOmitidas.has(e.id));
  if (!candidato) {
    document.getElementById("oferta-encadenada").style.display = "none";
    return;
  }
  ofertaEncadenadaActual = candidato;
  document.getElementById("enc-titulo").textContent = `🏪 ${candidato.tiendaNombre} · $${candidato.costoEnvio} MXN`;
  document.getElementById("enc-sub").textContent = `${candidato.distanciaKm?.toFixed(1) || "?"} km · ${candidato.quienPagaEnvio === "tienda" ? "Paga tienda" : "Cobrar al cliente"}`;
  document.getElementById("oferta-encadenada").style.display = "block";
}

document.getElementById("btn-enc-rechazar").onclick = () => {
  if (ofertaEncadenadaActual) ofertasOmitidas.add(ofertaEncadenadaActual.id);
  document.getElementById("oferta-encadenada").style.display = "none";
};

document.getElementById("btn-enc-aceptar").onclick = async () => {
  if (!ofertaEncadenadaActual) return;
  await updateDoc(doc(db, "envios", ofertaEncadenadaActual.id), {
    estado: "asignado",
    repartidorUid: usuarioActual.uid,
    enCola: true,
    asignadoEn: serverTimestamp()
  });
  document.getElementById("oferta-encadenada").style.display = "none";
  ofertaEncadenadaActual = null;
};

// ============================================
// INTERFAZ: DISPONIBLES Y VIAJE ACTIVO
// ============================================
function actualizarUI() {
  const pDesc = document.getElementById("estado-desconectado");
  const pDisp = document.getElementById("panel-disponibles");
  const pViaje = document.getElementById("panel-viaje-activo");

  if (viajeActivo) {
    pDesc.style.display = "none"; pDisp.style.display = "none"; pViaje.style.display = "block";
    renderViajeActivo();
  } else if (estaConectado) {
    pDesc.style.display = "none"; pDisp.style.display = "block"; pViaje.style.display = "none";
    dibujarDisponibles();
  } else {
    pDesc.style.display = "block"; pDisp.style.display = "none"; pViaje.style.display = "none";
  }
}

function obtenerDisponiblesPorVehiculo() {
  const maxKm = vehiculo === "bici" ? 4 : 40;
  return enviosDisponibles.filter(e => (e.distanciaKm || 0) <= maxKm);
}

unction obtenerDisponiblesPorVehiculo() {
  const maxKm = vehiculo === "bici" ? 4 : 40;
  return enviosDisponibles.filter(e => (e.distanciaKm || 0) <= maxKm);
}

function dibujarDisponibles() {
  const filtrados = obtenerDisponiblesPorVehiculo();
  document.getElementById("contador-disponibles").textContent = `Solicitudes disponibles (${filtrados.length})`;
  const cont = document.getElementById("lista-disponibles");
  cont.innerHTML = "";

  if (!filtrados.length) {
    const limiteTxt = vehiculo === "bici" ? "≤ 4 km (bici)" : "≤ 40 km (moto)";
    cont.innerHTML = `<div class="nota-chica" style="text-align:center; padding:16px 0;">Esperando solicitudes ${limiteTxt}...</div>`;
    return;
  }

  filtrados.forEach(e => {
    const card = document.createElement("div");
    card.className = "envio-card";
    const cobroTxt = e.quienPagaEnvio === "tienda" ? "🏪 Paga la tienda al recoger" : `💵 Cobrar $${e.costoEnvio} al cliente`;
    card.innerHTML = `
      <div class="envio-card-top">
        <span class="badge-origen">${(e.origenApp || "TIANGUIS").toUpperCase()}</span>
        <span class="viaje-ganancia">$${e.costoEnvio} MXN</span>
      </div>
      <div style="font-weight:700; margin-top:6px;">🏪 ${e.tiendaNombre}</div>
      <div class="nota-chica">${e.distanciaKm?.toFixed(1) || "?"} km · ${cobroTxt}</div>
      <button type="button" class="btn-verde" style="margin-top:10px;">Aceptar viaje</button>
    `;
    card.querySelector("button").onclick = async () => {
      await updateDoc(doc(db, "envios", e.id), {
        estado: "asignado",
        repartidorUid: usuarioActual.uid,
        enCola: false,
        asignadoEn: serverTimestamp()
      });
      await sincronizarPedidoChat(e.pedidoId, "asignado", "🛵 Repartidor asignado, va en camino a la tienda.");
    };
    cont.appendChild(card);
  });
}

function renderViajeActivo() {
  const v = viajeActivo;
  const yendoATienda = v.estado === "asignado";

  document.getElementById("viaje-origen-badge").textContent = (v.origenApp || "TIANGUIS").toUpperCase();
  document.getElementById("viaje-fase-badge").textContent = yendoATienda ? "1. Ir a tienda" : "2. Ir a entregar";
  document.getElementById("viaje-ganancia").textContent = `$${v.costoEnvio} MXN`;

  document.getElementById("viaje-cobro-box").textContent = v.quienPagaEnvio === "tienda"
    ? `🏪 Envío pagado por la tienda: cobra $${v.costoEnvio} al recoger.`
    : `💵 Cobra $${v.costoEnvio} MXN al cliente al entregar.`;

  document.getElementById("card-tienda").classList.toggle("activo", yendoATienda);
  document.getElementById("card-cliente").classList.toggle("activo", !yendoATienda);

  document.getElementById("viaje-tienda-nombre").textContent = v.tiendaNombre || "Tienda";
  document.getElementById("viaje-tienda-dir").textContent = v.origen?.direccion || "Ubicación en mapa";
  const telT = (v.origen?.telefono || "").replace(/\D/g, "");
  document.getElementById("btn-llamar-tienda").href = telT ? `tel:${telT}` : "#";
  document.getElementById("btn-wa-tienda").href = telT ? `https://wa.me/52${telT}` : "#";

  document.getElementById("viaje-cliente-nombre").textContent = v.destino?.nombre || "Cliente";
  document.getElementById("viaje-cliente-dir").textContent = v.destino?.direccion || "Ubicación en mapa";
  const telC = (v.destino?.telefono || "").replace(/\D/g, "");
  document.getElementById("btn-llamar-cliente").href = telC ? `tel:${telC}` : "#";
  document.getElementById("btn-wa-cliente").href = telC ? `https://wa.me/52${telC}` : "#";

  const avisoCola = document.getElementById("aviso-siguiente-en-cola");
  if (viajeEnCola) {
    avisoCola.style.display = "block";
    avisoCola.textContent = `⚡ Siguiente viaje en cola: ${viajeEnCola.tiendaNombre} ($${viajeEnCola.costoEnvio})`;
  } else {
    avisoCola.style.display = "none";
  }

  const btnAccion = document.getElementById("btn-accion-viaje");
  btnAccion.textContent = yendoATienda ? "📦 Ya recogí el pedido (Ir a entregar)" : "✓ Marcar pedido como entregado";
  btnAccion.style.background = yendoATienda ? "var(--principal)" : "var(--cta)";
  btnAccion.onclick = async () => {
    if (yendoATienda) {
      await updateDoc(doc(db, "envios", v.id), { estado: "en_camino", recogidoEn: serverTimestamp() });
      await sincronizarPedidoChat(v.pedidoId, "en_camino", "📦 El repartidor ya recogió tu pedido y va hacia ti.");
   } else {
      if (v.pinEntrega) {
        const ingresado = prompt("Pide al cliente el PIN de 4 dígitos para confirmar la entrega:");
        if (ingresado === null) return;
        if (ingresado.trim() !== String(v.pinEntrega)) {
          alert("❌ PIN incorrecto. Verifica el código con el cliente para completar la entrega.");
          return;
        }
      }
      await updateDoc(doc(db, "envios", v.id), { estado: "completado", completadoEn: serverTimestamp() });
       await sincronizarPedidoChat(v.pedidoId, "completado", "✅ Pedido entregado con éxito.");
       if (viajeEnCola) {
       await updateDoc(doc(db, "envios", viajeEnCola.id), { enCola: false });
   }  
 }
  };
}

function detenerTodo() {
  if (unsubDisponibles) unsubDisponibles();
  if (unsubMisViajes) unsubMisViajes();
  if (watchId) { navigator.geolocation.clearWatch(watchId); watchId = null; }
}
