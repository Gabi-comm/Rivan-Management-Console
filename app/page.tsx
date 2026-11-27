import { Hero } from "@/components/landing/Hero";
import { HowItWorks } from "@/components/landing/HowItWorks";
import { Navbar } from "@/components/landing/Navbar";
import { CallToAction, Footer, Lab, Services } from "@/components/landing/Sections";

export default function Home() {
  return (
    <>
      <Navbar />
      <main className="flex-1">
        <Hero />
        <HowItWorks />
        <Services />
        <Lab />
        <CallToAction />
      </main>
      <Footer />
    </>
  );
}
