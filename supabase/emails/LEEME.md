# Mails de autenticación con la marca de Andorinas

Generados por `node scripts/emails.mjs`. Se pegan en Supabase → Authentication → Emails → Templates
(requiere SMTP propio: Gmail de andorinaslp@gmail.com con contraseña de aplicación).

- **Confirm sign up** → `confirmar.html` · asunto: “Confirmá tu cuenta en ControlAr”
- **Reset password** → `recuperar.html` · asunto: “Elegí una contraseña nueva para ControlAr”
- **Invite user** → `invitar.html` · asunto: “Andorinas te invitó a ControlAr”
- **Change email address** → `cambio_email.html` · asunto: “Confirmá tu nuevo email en ControlAr”
- **Magic Link** → `codigo.html` · asunto: “Tu código para firmar en ControlAr”
