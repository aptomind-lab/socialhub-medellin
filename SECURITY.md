# Seguridad de la plataforma

## Qué protege hoy
- **Sesiones:** token firmado (HS256, 12 h). Al cambiar o restablecer la contraseña se cierran las demás sesiones.
- **Contraseñas:** mínimo 8 caracteres con letra y número, sin claves comunes ni la de ejemplo; cifradas con bcrypt.
- **Fuerza bruta:** límites por IP y por ID en el ingreso, el enlace del correo y «olvidé mi contraseña»; respuesta idéntica si el ID no existe.
- **Enlaces del correo (restablecer / entrar):** solo se guarda su hash, duran 1 h (restablecer) y son de un solo uso.
- **Permisos:** cada ruta comprueba rol y alcance (sistema / módulo / mesa). Nadie puede subirse su propio rango, reactivarse, ni
  firmar, escanear o consultar invitados fuera de su alcance. Solo líderes eliminan usuarios.
- **Inyección de código (XSS):** todo texto del servidor se escapa en el panel; el registro público rechaza nombres/teléfonos con
  símbolos de código; la política CSP bloquea scripts y atributos en línea aunque algo se escapara.
- **Cabeceras:** CSP, anti-frames, HSTS, nosniff, sin caché en `/api`.
- **Servidor:** límite global de peticiones, tamaño máximo de cuerpo, errores sin detalles internos, avisos push solo a servicios de
  los navegadores, sin siembra de cuentas de ejemplo en producción.

## Lista para Railway (variables)
- `NODE_ENV=production`
- `JWT_SECRET` aleatorio de 32+ caracteres (`openssl rand -hex 32`)
- `FRONTEND_URL` con tu dominio (no `*`)
- `PUBLIC_BASE_URL`, `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`
- `DB_PATH` apuntando al volumen persistente

## Pendiente / decisiones
- Algunas cuentas pueden seguir con una contraseña por defecto antiguas: el servidor lo informa en su registro al arrancar
  («cuentas todavía usan una contraseña por defecto»). No se cambia nada automáticamente.
- Guardar la sesión en `localStorage` es práctico pero no inmune a robo por XSS; por eso el escape y la CSP son la defensa principal.
