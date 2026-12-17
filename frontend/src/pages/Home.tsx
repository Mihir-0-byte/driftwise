import { useEffect } from "react";
import Reel from "../reel/Reel";

export default function Home() {
  useEffect(() => {
    document.title = "Driftwise: every trip starts with a view";
  }, []);
  return <Reel />;
}
