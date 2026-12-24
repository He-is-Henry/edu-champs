import { generateVAPIDKeys } from "web-push";

const keys = generateVAPIDKeys();
console.log("Add these to the server environment (Render: Environment tab):\n");
console.log(`VAPID_PUBLIC_KEY=${keys.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${keys.privateKey}`);
console.log(
  "\nKeep the private key secret. Changing the pair later signs every device out of push.",
);
