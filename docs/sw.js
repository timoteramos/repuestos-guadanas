/**
 * PROPÓSITO DEL ARCHIVO:
 * Service Worker de la Progressive Web App (PWA).
 * Permite que la aplicación cargue instantáneamente y funcione sin conexión a internet (offline)
 * almacenando en caché los archivos estáticos (HTML, CSS, JS y librerías), mientras deja pasar
 * directamente hacia el servidor las peticiones dinámicas de la API (/auth/, /sync/, etc.).
 */

// Nombre y versión de la caché; cambiar este nombre obliga a actualizar los archivos en los dispositivos
const CACHE_NAME = 'taller-guaranas-v31';

// Lista de recursos esenciales que se guardarán en el dispositivo para uso sin internet
const ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/styles.css',
  './js/db.js',
  './js/sync.js',
  './js/app.js',
  './icono-taller.jpeg',
  'https://unpkg.com/dexie@4.0.8/dist/dexie.js',
  'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js'
];

// Evento 'install': se ejecuta al instalar el Service Worker y descarga todos los ASSETS en caché
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  // Fuerza al nuevo Service Worker a activarse de inmediato sin esperar a cerrar pestañas
  self.skipWaiting();
});

// Evento 'activate': limpia versiones antiguas de la caché para liberar espacio y evitar archivos viejos
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  // Toma el control inmediato de todas las pestañas abiertas
  self.clients.claim();
});

// Evento 'fetch': intercepta todas las peticiones de red de la aplicación
self.addEventListener('fetch', (event) => {
  // Las peticiones a endpoints de la API van directo a la red sin pasar por caché
  if (
    event.request.url.includes('/auth/') ||
    event.request.url.includes('/sync/') ||
    event.request.url.includes('/usuarios') ||
    event.request.url.includes('/equipo/') ||
    event.request.url.includes('/health')
  ) {
    return;
  }
  // Estrategia Cache-First: responde desde la caché local si existe; si no, busca en internet
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request))
  );
});