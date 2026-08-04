import type { GoldPlanVm } from '@arena-brain/shared';

export function GoldPlanCard({ plan }: { plan: GoldPlanVm }) {
  return (
    <section className="panel gold-plan">
      <div className="gold-primary">
        <p className="gold-primary-title">{plan.primary.title}</p>
        <p className="gold-primary-detail">{plan.primary.detail}</p>
        {plan.primary.reasons.length > 0 && (
          <ul className="gold-reasons">
            {plan.primary.reasons.map((reason, i) => (
              <li key={i}>{reason}</li>
            ))}
          </ul>
        )}
      </div>
      {plan.alternatives.length > 0 && (
        <div className="gold-alternatives">
          {plan.alternatives.map((alt, i) => (
            <div key={i} className="gold-alt">
              <p className="gold-alt-title">{alt.title}</p>
              <p className="gold-alt-detail">{alt.detail}</p>
            </div>
          ))}
        </div>
      )}
      {plan.projection.length > 0 && (
        <ul className="gold-projection">
          {plan.projection.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
