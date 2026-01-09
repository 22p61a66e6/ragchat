import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getFirestore } from "firebase/firestore";
import { getStorage } from "firebase/storage";

const firebaseConfig = {
  apiKey: "AIzaSyCcYI8vQoEfMHfGy0aIhK0R1lgMAgIIuFY",
  authDomain: "ragchat-a6ab9.firebaseapp.com",
  projectId: "ragchat-a6ab9",
  storageBucket: "ragchat-a6ab9.firebasestorage.app",
  messagingSenderId: "447192481626",
  appId: "1:447192481626:web:699cc3b3457fcca9883d63",
  measurementId: "G-0P0467DCS6"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);

// Export Firebase services for use throughout your app
export const auth = getAuth(app);
export const db = getFirestore(app);

export default app;
