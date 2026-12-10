import React from "react";

interface HeroGreetingProps {
  visible?: boolean;
}

export default function HeroGreeting({ visible = true }: HeroGreetingProps) {
  if (!visible) return null;

  return (
    <div className="flex flex-col items-center justify-center text-center px-4 animate-in fade-in slide-in-from-bottom-3 duration-500">
      <h1 className="font-serif text-[#16151f] tracking-tight font-normal text-[clamp(34px,4vw,56px)] leading-[1.15]">
        How may I assist you?
      </h1>
      <p className="mt-2.5 text-sm md:text-base text-[#6d6b80] font-normal tracking-normal">
        Say “Hey Indra” or type a command below.
      </p>
    </div>
  );
}

