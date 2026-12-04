// Tema elegido (luna = modo noche, claro): se aplica antes de pintar para que la pantalla no parpadee.
// Va en un archivo aparte porque la política de seguridad no permite scripts en línea.
try {
  if (localStorage.getItem('mx_theme') === 'light') {
    document.documentElement.dataset.theme = 'light';
    var m = document.querySelector('meta[name="theme-color"]'); if (m) m.setAttribute('content', '#F7F3EA');
  }
} catch (e) { /* sin almacenamiento: queda el modo día */ }
